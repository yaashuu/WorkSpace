import { Request, Response, NextFunction } from 'express';
import { ClientSession, isValidObjectId, Types } from 'mongoose';
import {
  User,
  IUser,
  IUserDocument,
  managerVersionFilter,
  toUserProfile,
} from '../models/User';
import {
  EmployeeProfile,
  IEmployeeProfileDocument,
  toEmployeeProfileResponse,
} from '../models/EmployeeProfile';
import { HrAuditLog, toHrAuditLogResponse } from '../models/HrAuditLog';
import { Project } from '../models/Project';
import { ProjectMembership } from '../models/ProjectMembership';
import {
  createEmployeeSchema,
  updateEmployeeSchema,
  updateMyProfileSchema,
  assignReportingManagerSchema,
  listEmployeesQuerySchema,
  myTeamQuerySchema,
  listHrAuditLogsQuerySchema,
} from '../validations/employee';
import { hashPassword } from '../utils/password';
import { signToken } from '../utils/jwt';
import { generateNextEmployeeCode } from '../utils/employeeCode';
import { withTransaction, checkTransactionSupport } from '../utils/transaction';
import { withManagerLock } from '../utils/managerLock';
import { disconnectUserSockets } from '../sockets';
import { AppError } from '../errors/AppError';

const MAX_HIERARCHY_DEPTH = 100;

const escapeRegex = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const resolveTargetUserAndProfile = async (
  rawId: string | string[] | undefined,
  session?: ClientSession | null
): Promise<{ targetUser: IUserDocument; profile: IEmployeeProfileDocument | null }> => {
  const id = Array.isArray(rawId) ? rawId[0] : rawId;
  if (!id || !isValidObjectId(id)) {
    throw new AppError('Invalid employee identifier format', 400, 'INVALID_ID');
  }

  let targetUser: IUserDocument | null = await User.findById(id).session(session ?? null);
  let profile: IEmployeeProfileDocument | null = null;

  if (targetUser) {
    profile = await EmployeeProfile.findOne({ userId: targetUser._id }).session(session ?? null);
  } else {
    profile = await EmployeeProfile.findById(id).session(session ?? null);
    if (profile) {
      targetUser = await User.findById(profile.userId).session(session ?? null);
    }
  }

  if (!targetUser) {
    throw new AppError('Employee not found', 404, 'EMPLOYEE_NOT_FOUND');
  }

  return { targetUser, profile };
};

const validateReportingManagerAssignment = async (
  targetUserId: Types.ObjectId,
  reportingManagerId: string | null,
  session?: ClientSession | null
): Promise<Types.ObjectId | null> => {
  if (reportingManagerId === null) {
    return null;
  }

  if (targetUserId.equals(reportingManagerId)) {
    throw new AppError(
      'An employee cannot be assigned as their own reporting manager',
      400,
      'SELF_REPORTING_MANAGER'
    );
  }

  const managerUser = await User.findById(reportingManagerId).session(session ?? null);
  if (!managerUser) {
    throw new AppError('Designated reporting manager not found', 404, 'MANAGER_NOT_FOUND');
  }

  if (!managerUser.isActive) {
    throw new AppError(
      'Designated reporting manager account is inactive',
      400,
      'INACTIVE_MANAGER'
    );
  }

  if (managerUser.globalRole !== 'MANAGER') {
    throw new AppError(
      'Only active users with global role MANAGER can be assigned as a reporting manager',
      400,
      'INVALID_REPORTING_MANAGER'
    );
  }

  const managerOwnProfile = await EmployeeProfile.findOne({ userId: managerUser._id })
    .select('employmentStatus reportingManagerId')
    .session(session ?? null)
    .lean();

  if (managerOwnProfile && managerOwnProfile.employmentStatus !== 'ACTIVE') {
    throw new AppError(
      'Designated reporting manager employment status is inactive',
      400,
      'INACTIVE_MANAGER'
    );
  }

  // Prevent reporting cycles by walking upward from the proposed reporting manager
  const visited = new Set<string>([targetUserId.toString()]);
  let currentId: Types.ObjectId | null = managerUser._id;
  let depth = 0;

  while (currentId) {
    if (visited.has(currentId.toString())) {
      throw new AppError(
        'Assigning this reporting manager would create a circular reporting relationship',
        400,
        'REPORTING_CYCLE'
      );
    }
    visited.add(currentId.toString());

    if (++depth > MAX_HIERARCHY_DEPTH) {
      throw new AppError(
        'Reporting hierarchy depth limit exceeded',
        400,
        'REPORTING_CYCLE'
      );
    }

    const upstream: { reportingManagerId?: Types.ObjectId | null } | null =
      await EmployeeProfile.findOne({ userId: currentId })
        .select('reportingManagerId')
        .session(session ?? null)
        .lean();

    currentId = upstream?.reportingManagerId ?? null;
  }

  // Coordinate via shared atomic guard on the Manager User document so concurrent
  // demotion/deactivation transactions serialize or conflict on replica sets.
  const guardedManager = await User.findOneAndUpdate(
    {
      _id: managerUser._id,
      globalRole: 'MANAGER',
      isActive: true,
    },
    { $inc: { managerAssignmentVersion: 1 } },
    {
      returnDocument: 'after',
      ...(session ? { session } : {}),
    }
  );
  if (!guardedManager) {
    throw new AppError(
      'Designated reporting manager is no longer an active Manager',
      409,
      'MANAGER_CONCURRENCY_CONFLICT'
    );
  }

  return guardedManager._id;
};

const createEmployeeProfileWithCodeRetry = async (
  payload: {
    userId: Types.ObjectId;
    reportingManagerId: Types.ObjectId | null;
    joiningDate: Date | null;
    employmentStatus: 'ACTIVE' | 'INACTIVE';
    employmentType: 'FULL_TIME' | 'PART_TIME' | 'CONTRACT' | 'INTERN';
  },
  session: ClientSession | null
): Promise<IEmployeeProfileDocument> => {
  const sessionOpts = session ? { session } : {};
  const maxAttempts = 5;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const employeeCode = await generateNextEmployeeCode(session);
    try {
      const [created] = await EmployeeProfile.create(
        [
          {
            userId: payload.userId,
            employeeCode,
            reportingManagerId: payload.reportingManagerId,
            joiningDate: payload.joiningDate,
            employmentStatus: payload.employmentStatus,
            employmentType: payload.employmentType,
          },
        ],
        sessionOpts
      );
      return created;
    } catch (err: unknown) {
      const mongoErr = err as { code?: number; keyPattern?: Record<string, unknown> };
      const isEmployeeCodeDup =
        mongoErr?.code === 11000 && Boolean(mongoErr?.keyPattern?.employeeCode);
      if (isEmployeeCodeDup && !session && attempt < maxAttempts - 1) {
        continue;
      }
      throw err;
    }
  }

  throw new AppError('Failed to allocate unique employee code', 500, 'EMPLOYEE_CODE_GENERATION_FAILED');
};

/**
 * POST /api/v1/employees
 * Admin or HR_MANAGER creates an employee/manager/HR account with a temporary password
 * and an associated EmployeeProfile.
 */
export const createEmployee = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const validated = createEmployeeSchema.parse(req.body);
    const actor = req.user!;

    // Role creation authorization matrix
    if (validated.globalRole === 'ADMIN') {
      throw new AppError(
        'Administrator accounts can only be provisioned via the controlled Admin bootstrap mechanism',
        403,
        'FORBIDDEN'
      );
    }

    if (actor.globalRole === 'HR_MANAGER' && validated.globalRole === 'HR_MANAGER') {
      throw new AppError(
        'HR Managers can only create EMPLOYEE and MANAGER accounts',
        403,
        'FORBIDDEN'
      );
    }

    const existingEmail = await User.findOne({ email: validated.email });
    if (existingEmail) {
      throw new AppError('An account with this email already exists', 409, 'DUPLICATE_EMAIL');
    }

    const newUserId = new Types.ObjectId();
    const passwordHash = await hashPassword(validated.temporaryPassword);
    const joiningDate =
      validated.joiningDate === undefined
        ? new Date()
        : validated.joiningDate === null
        ? null
        : new Date(validated.joiningDate);
    const employmentType = validated.employmentType ?? 'FULL_TIME';

    const lockIds =
      validated.reportingManagerId !== undefined && validated.reportingManagerId !== null
        ? [validated.reportingManagerId]
        : [];

    const createdResult = await withManagerLock(lockIds, async () => {
      let createdUserId: Types.ObjectId | null = null;
      let createdProfileId: Types.ObjectId | null = null;
      const createdAuditIds: Types.ObjectId[] = [];

      try {
        return await withTransaction(async (session) => {
          createdUserId = null;
          createdProfileId = null;
          createdAuditIds.length = 0;

          const sessionOpts = session ? { session } : {};

          const duplicateEmail = await User.findOne({ email: validated.email }).session(
            session ?? null
          );
          if (duplicateEmail) {
            throw new AppError('An account with this email already exists', 409, 'DUPLICATE_EMAIL');
          }

          const resolvedManagerId =
            validated.reportingManagerId !== undefined && validated.reportingManagerId !== null
              ? await validateReportingManagerAssignment(
                  newUserId,
                  validated.reportingManagerId,
                  session
                )
              : null;

          const [newUser] = await User.create(
            [
              {
                _id: newUserId,
                email: validated.email,
                passwordHash,
                fullName: validated.fullName,
                avatarUrl: null,
                globalRole: validated.globalRole,
                isActive: true,
                mustChangePassword: true,
              },
            ],
            sessionOpts
          );
          createdUserId = newUser._id;

          const profile = await createEmployeeProfileWithCodeRetry(
            {
              userId: newUser._id,
              reportingManagerId: resolvedManagerId,
              joiningDate,
              employmentStatus: 'ACTIVE',
              employmentType,
            },
            session
          );
          createdProfileId = profile._id;

          // Standalone defense-in-depth post-write verification against external concurrent mutations
          if (!session && resolvedManagerId) {
            const managerStillEligible = await User.exists({
              _id: resolvedManagerId,
              globalRole: 'MANAGER',
              isActive: true,
            });
            if (!managerStillEligible) {
              throw new AppError(
                'Designated reporting manager was concurrently demoted or deactivated. Please retry.',
                409,
                'MANAGER_CONCURRENCY_CONFLICT'
              );
            }
          }

          const [createdAudit] = await HrAuditLog.create(
            [
              {
                actorId: actor._id,
                targetUserId: newUser._id,
                action: 'EMPLOYEE_ACCOUNT_CREATED',
                entityType: 'USER',
                entityId: newUser._id,
                metadata: {
                  assignedRole: newUser.globalRole,
                  employeeCode: profile.employeeCode,
                  mustChangePassword: true,
                },
              },
            ],
            sessionOpts
          );
          createdAuditIds.push(createdAudit._id);

          if (resolvedManagerId) {
            const [mgrAudit] = await HrAuditLog.create(
              [
                {
                  actorId: actor._id,
                  targetUserId: newUser._id,
                  action: 'REPORTING_MANAGER_ASSIGNED',
                  entityType: 'EMPLOYEE_PROFILE',
                  entityId: profile._id,
                  metadata: {
                    previousManagerId: null,
                    newManagerId: resolvedManagerId.toString(),
                  },
                },
              ],
              sessionOpts
            );
            createdAuditIds.push(mgrAudit._id);
          }

          return { user: newUser, profile };
        });
      } catch (txError) {
        // Compensating cleanup on standalone MongoDB instances without replica-set transactions
        const supportsTx = await checkTransactionSupport();
        if (!supportsTx) {
          if (createdAuditIds.length > 0) {
            await HrAuditLog.deleteMany({ _id: { $in: createdAuditIds } }).catch(() => {});
          }
          if (createdProfileId) {
            await EmployeeProfile.deleteOne({ _id: createdProfileId }).catch(() => {});
          }
          if (createdUserId) {
            await User.deleteOne({ _id: createdUserId }).catch(() => {});
          }
        }
        throw txError;
      }
    });

    await createdResult.profile.populate(
      'reportingManagerId',
      'fullName email avatarUrl globalRole isActive'
    );

    res.status(201).json({
      success: true,
      data: {
        user: toUserProfile(createdResult.user),
        employeeProfile: toEmployeeProfileResponse(createdResult.profile),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

export interface ManagedProjectSummary {
  _id: string;
  name: string;
  key: string;
}

export interface EmployeeRelationshipContext {
  isDirectReport: boolean;
  isProjectMember: boolean;
  managedProjects: ManagedProjectSummary[];
}

export interface AuthorizedProjectMembershipSummary {
  projectId: string;
  name: string;
  key: string;
  status: string;
  visibility: string;
  isPrimaryManager: boolean;
  joinedAt: string;
}

/**
 * Resolves the authorized set of employees visible to a MANAGER:
 * 1) Direct reports (EmployeeProfile.reportingManagerId === managerId)
 * 2) Active members of projects where Project.primaryManagerId === managerId (excluding self)
 * Deduplicated per user with relationship context preserved.
 */
const resolveManagerEmployeeScope = async (
  managerId: Types.ObjectId
): Promise<Map<string, EmployeeRelationshipContext>> => {
  const [directReportProfiles, managedProjects] = await Promise.all([
    EmployeeProfile.find({ reportingManagerId: managerId }).select('userId').lean(),
    Project.find({ primaryManagerId: managerId }).select('_id name key').lean(),
  ]);

  const scopeMap = new Map<string, EmployeeRelationshipContext>();

  const ensureEntry = (userIdStr: string): EmployeeRelationshipContext => {
    let entry = scopeMap.get(userIdStr);
    if (!entry) {
      entry = {
        isDirectReport: false,
        isProjectMember: false,
        managedProjects: [],
      };
      scopeMap.set(userIdStr, entry);
    }
    return entry;
  };

  for (const prof of directReportProfiles) {
    if (prof.userId) {
      const entry = ensureEntry(prof.userId.toString());
      entry.isDirectReport = true;
    }
  }

  if (managedProjects.length > 0) {
    const projectMap = new Map<string, ManagedProjectSummary>();
    for (const p of managedProjects) {
      projectMap.set(p._id.toString(), {
        _id: p._id.toString(),
        name: p.name,
        key: p.key,
      });
    }

    const memberships = await ProjectMembership.find({
      projectId: { $in: managedProjects.map((p) => p._id) },
      status: 'ACTIVE',
    })
      .select('userId projectId')
      .lean();

    for (const m of memberships) {
      if (!m.userId || m.userId.equals(managerId)) {
        continue;
      }
      const entry = ensureEntry(m.userId.toString());
      entry.isProjectMember = true;
      const projSummary = projectMap.get(m.projectId.toString());
      if (projSummary && !entry.managedProjects.some((p) => p._id === projSummary._id)) {
        entry.managedProjects.push(projSummary);
      }
    }
  }

  return scopeMap;
};

/**
 * Returns active project memberships for targetUserId strictly filtered by what
 * the requesting viewer is permitted to know:
 * - ADMIN or self: all active memberships of targetUserId
 * - MANAGER: only projects where viewer is primaryManagerId OR holds an active membership
 * - HR_MANAGER: only PUBLIC projects or projects where HR_MANAGER holds an active membership
 */
const getAuthorizedProjectMembershipsForViewer = async (
  targetUserId: Types.ObjectId,
  actor: IUserDocument
): Promise<AuthorizedProjectMembershipSummary[]> => {
  const targetMemberships = await ProjectMembership.find({
    userId: targetUserId,
    status: 'ACTIVE',
  })
    .select('projectId joinedAt')
    .lean();

  if (targetMemberships.length === 0) {
    return [];
  }

  const projectIds = targetMemberships.map((m) => m.projectId);
  const [projects, actorMemberships] = await Promise.all([
    Project.find({ _id: { $in: projectIds } })
      .select('_id name key status visibility primaryManagerId')
      .lean(),
    actor.globalRole === 'ADMIN' || targetUserId.equals(actor._id)
      ? Promise.resolve([])
      : ProjectMembership.find({
          userId: actor._id,
          projectId: { $in: projectIds },
          status: 'ACTIVE',
        })
          .select('projectId')
          .lean(),
  ]);

  const projectById = new Map(projects.map((p) => [p._id.toString(), p]));
  const actorMemberProjectIds = new Set(actorMemberships.map((m) => m.projectId.toString()));
  const isSelf = targetUserId.equals(actor._id);

  const authorized: AuthorizedProjectMembershipSummary[] = [];

  for (const membership of targetMemberships) {
    const project = projectById.get(membership.projectId.toString());
    if (!project) continue;

    const projIdStr = project._id.toString();
    let canSeeProject = false;

    if (actor.globalRole === 'ADMIN' || isSelf) {
      canSeeProject = true;
    } else if (actor.globalRole === 'MANAGER') {
      canSeeProject =
        project.primaryManagerId.equals(actor._id) || actorMemberProjectIds.has(projIdStr);
    } else if (actor.globalRole === 'HR_MANAGER') {
      canSeeProject = project.visibility === 'PUBLIC' || actorMemberProjectIds.has(projIdStr);
    }

    if (!canSeeProject) continue;

    authorized.push({
      projectId: projIdStr,
      name: project.name,
      key: project.key,
      status: project.status,
      visibility: project.visibility,
      isPrimaryManager: project.primaryManagerId.equals(targetUserId),
      joinedAt:
        membership.joinedAt instanceof Date
          ? membership.joinedAt.toISOString()
          : String(membership.joinedAt),
    });
  }

  authorized.sort((a, b) => a.name.localeCompare(b.name));
  return authorized;
};

const queryAndFilterEmployees = async (params: {
  baseUserIds?: Types.ObjectId[];
  scopeMap?: Map<string, EmployeeRelationshipContext>;
  role?: string;
  status?: 'ACTIVE' | 'INACTIVE';
  employmentType?: string;
  relationship?: 'DIRECT_REPORT' | 'PROJECT_MEMBER' | 'BOTH';
  search?: string;
  sortBy?: 'fullName' | 'joiningDate' | 'createdAt';
  sortOrder?: 'asc' | 'desc';
}) => {
  if (params.baseUserIds && params.baseUserIds.length === 0) {
    return [];
  }

  const userFilter: Record<string, unknown> = {};
  if (params.baseUserIds) {
    userFilter._id = { $in: params.baseUserIds };
  }
  if (params.role) {
    userFilter.globalRole = params.role;
  }
  if (params.status) {
    userFilter.isActive = params.status === 'ACTIVE';
  }

  const users = await User.find(userFilter).sort({ createdAt: -1 });
  if (users.length === 0) {
    return [];
  }

  const userIds = users.map((u) => u._id);
  const profiles = await EmployeeProfile.find({ userId: { $in: userIds } }).populate(
    'reportingManagerId',
    'fullName email avatarUrl globalRole isActive'
  );

  const profileByUserId = new Map<string, IEmployeeProfileDocument>();
  for (const p of profiles) {
    profileByUserId.set(p.userId.toString(), p);
  }

  let items = users.map((u) => {
    const prof = profileByUserId.get(u._id.toString()) ?? null;
    const relationshipContext = params.scopeMap
      ? params.scopeMap.get(u._id.toString()) ?? null
      : undefined;
    return {
      user: toUserProfile(u),
      employeeProfile: prof ? toEmployeeProfileResponse(prof) : null,
      ...(relationshipContext !== undefined ? { relationshipContext } : {}),
    };
  });

  if (params.employmentType) {
    items = items.filter(
      (item) => item.employeeProfile?.employmentType === params.employmentType
    );
  }

  if (params.relationship && params.scopeMap) {
    items = items.filter((item) => {
      const ctx = item.relationshipContext;
      if (!ctx) return false;
      if (params.relationship === 'DIRECT_REPORT') return ctx.isDirectReport;
      if (params.relationship === 'PROJECT_MEMBER') return ctx.isProjectMember;
      return ctx.isDirectReport && ctx.isProjectMember;
    });
  }

  if (params.search) {
    const regex = new RegExp(escapeRegex(params.search), 'i');
    items = items.filter(
      (item) =>
        regex.test(item.user.fullName) ||
        regex.test(item.user.email) ||
        Boolean(item.employeeProfile && regex.test(item.employeeProfile.employeeCode)) ||
        Boolean(
          item.relationshipContext?.managedProjects.some(
            (p) => regex.test(p.name) || regex.test(p.key)
          )
        )
    );
  }

  const sortBy = params.sortBy ?? 'createdAt';
  const sortOrder = params.sortOrder ?? (sortBy === 'fullName' ? 'asc' : 'desc');
  const dir = sortOrder === 'asc' ? 1 : -1;

  items.sort((a, b) => {
    if (sortBy === 'fullName') {
      return a.user.fullName.localeCompare(b.user.fullName) * dir;
    }
    if (sortBy === 'joiningDate') {
      const aTime = a.employeeProfile?.joiningDate
        ? new Date(a.employeeProfile.joiningDate).getTime()
        : null;
      const bTime = b.employeeProfile?.joiningDate
        ? new Date(b.employeeProfile.joiningDate).getTime()
        : null;
      if (aTime === null && bTime === null) {
        return a.user.fullName.localeCompare(b.user.fullName);
      }
      if (aTime === null) return 1;
      if (bTime === null) return -1;
      return (aTime - bTime) * dir;
    }
    const aCreated = new Date(a.user.createdAt).getTime();
    const bCreated = new Date(b.user.createdAt).getTime();
    return (aCreated - bCreated) * dir;
  });

  return items;
};

/**
 * GET /api/v1/employees
 * - ADMIN / HR_MANAGER: lists all organization users & EmployeeProfiles (including inactive).
 * - MANAGER: lists only direct reports and active members of managed projects, deduplicated
 *   with relationship context metadata (including inactive records within authorized scope).
 */
export const listEmployees = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const query = listEmployeesQuerySchema.parse(req.query);
    const actor = req.user!;

    let baseUserIds: Types.ObjectId[] | undefined;
    let scopeMap: Map<string, EmployeeRelationshipContext> | undefined;

    if (actor.globalRole === 'MANAGER') {
      scopeMap = await resolveManagerEmployeeScope(actor._id);
      baseUserIds = Array.from(scopeMap.keys()).map((id) => new Types.ObjectId(id));
    }

    const allEmployees = await queryAndFilterEmployees({
      baseUserIds,
      scopeMap,
      role: query.role,
      status: query.status,
      employmentType: query.employmentType,
      relationship: query.relationship,
      search: query.search,
      sortBy: query.sortBy,
      sortOrder: query.sortOrder,
    });

    const total = allEmployees.length;
    const page = query.page;
    const limit = query.limit;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const startIndex = (page - 1) * limit;
    const pagedEmployees = allEmployees.slice(startIndex, startIndex + limit);

    res.status(200).json({
      success: true,
      data: {
        employees: pagedEmployees,
        total,
        pagination: {
          page,
          limit,
          total,
          totalPages,
        },
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/employees/me
 * Returns the authenticated user's profile, EmployeeProfile, and active project memberships.
 */
export const getMyEmployeeProfile = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const user = req.user!;
    const [profile, projectMemberships] = await Promise.all([
      EmployeeProfile.findOne({ userId: user._id }).populate(
        'reportingManagerId',
        'fullName email avatarUrl globalRole isActive'
      ),
      getAuthorizedProjectMembershipsForViewer(user._id, user),
    ]);

    res.status(200).json({
      success: true,
      data: {
        user: toUserProfile(user),
        employeeProfile: profile ? toEmployeeProfileResponse(profile) : null,
        projectMemberships,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/v1/employees/me
 * Self-service endpoint allowing any authenticated user to update ONLY their permitted
 * personal fields (fullName and email), while validating uniqueness and auditing changes.
 */
export const updateMyEmployeeProfile = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const validated = updateMyProfileSchema.parse(req.body);
    const actorId = req.user!._id;

    const { updatedUser, emailChanged } = await withManagerLock([actorId], async () => {
      let userSaved = false;
      let userSnapshot: {
        fullName: string;
        email: string;
        managerAssignmentVersion: number;
      } | null = null;
      let createdAuditId: Types.ObjectId | null = null;

      try {
        return await withTransaction(async (session) => {
          userSaved = false;
          userSnapshot = null;
          createdAuditId = null;

          const sessionOpts = session ? { session } : {};
          const freshUser = await User.findById(actorId).session(session ?? null);
          if (!freshUser) {
            throw new AppError('Employee not found', 404, 'EMPLOYEE_NOT_FOUND');
          }

          const nextFullName = validated.fullName ?? freshUser.fullName;
          const nextEmail = validated.email ?? freshUser.email;
          const fullNameChanged = nextFullName !== freshUser.fullName;
          const nextEmailChanged = nextEmail !== freshUser.email;

          if (!fullNameChanged && !nextEmailChanged) {
            return { updatedUser: freshUser, emailChanged: false };
          }

          if (nextEmailChanged) {
            const existingWithEmail = await User.findOne({
              email: nextEmail,
              _id: { $ne: freshUser._id },
            }).session(session ?? null);

            if (existingWithEmail) {
              throw new AppError(
                'An account with this email already exists',
                409,
                'DUPLICATE_EMAIL'
              );
            }
          }

          const previousVersion = freshUser.managerAssignmentVersion ?? 0;
          userSnapshot = {
            fullName: freshUser.fullName,
            email: freshUser.email,
            managerAssignmentVersion: previousVersion,
          };

          let savedUser: IUserDocument | null = null;
          try {
            savedUser = await User.findOneAndUpdate(
              {
                _id: freshUser._id,
                ...managerVersionFilter(previousVersion),
              },
              {
                $set: {
                  ...(fullNameChanged ? { fullName: nextFullName } : {}),
                  ...(nextEmailChanged ? { email: nextEmail } : {}),
                },
                $inc: { managerAssignmentVersion: 1 },
              },
              {
                returnDocument: 'after',
                runValidators: true,
                ...sessionOpts,
              }
            );
          } catch (err: unknown) {
            const mongoErr = err as { code?: number; keyPattern?: Record<string, unknown> };
            if (mongoErr?.code === 11000 && mongoErr?.keyPattern?.email) {
              throw new AppError(
                'An account with this email already exists',
                409,
                'DUPLICATE_EMAIL'
              );
            }
            throw err;
          }

          if (!savedUser) {
            throw new AppError(
              'Concurrent profile modification detected. Please retry.',
              409,
              'CONFLICT'
            );
          }
          userSaved = true;

          const changedFields: string[] = [];
          const changes: Record<string, { from: string; to: string }> = {};
          if (fullNameChanged) {
            changedFields.push('fullName');
            changes.fullName = { from: freshUser.fullName, to: nextFullName };
          }
          if (nextEmailChanged) {
            changedFields.push('email');
            changes.email = { from: freshUser.email, to: nextEmail };
          }

          const [auditDoc] = await HrAuditLog.create(
            [
              {
                actorId: savedUser._id,
                targetUserId: savedUser._id,
                action: 'SELF_PROFILE_UPDATED',
                entityType: 'USER',
                entityId: savedUser._id,
                metadata: {
                  changedFields,
                  changes,
                },
              },
            ],
            sessionOpts
          );
          createdAuditId = auditDoc._id;

          return { updatedUser: savedUser, emailChanged: nextEmailChanged };
        });
      } catch (txError) {
        const supportsTx = await checkTransactionSupport();
        if (!supportsTx) {
          if (createdAuditId) {
            await HrAuditLog.deleteOne({ _id: createdAuditId }).catch(() => {});
          }
          if (userSaved && userSnapshot) {
            await User.updateOne({ _id: actorId }, { $set: userSnapshot }).catch(() => {});
          }
        }
        throw txError;
      }
    });

    const [profile, projectMemberships] = await Promise.all([
      EmployeeProfile.findOne({ userId: updatedUser._id }).populate(
        'reportingManagerId',
        'fullName email avatarUrl globalRole isActive'
      ),
      getAuthorizedProjectMembershipsForViewer(updatedUser._id, updatedUser),
    ]);

    const refreshedToken = emailChanged
      ? signToken({
          userId: updatedUser._id.toString(),
          email: updatedUser.email,
          globalRole: updatedUser.globalRole,
        })
      : undefined;

    res.status(200).json({
      success: true,
      data: {
        user: toUserProfile(updatedUser),
        employeeProfile: profile ? toEmployeeProfileResponse(profile) : null,
        projectMemberships,
        ...(refreshedToken ? { token: refreshedToken } : {}),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/employees/my-team
 * Returns deduplicated direct reports AND active members of projects where the authenticated
 * MANAGER (or ADMIN) is Primary Project Manager, with clear relationship context metadata.
 */
export const getMyTeam = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const query = myTeamQuerySchema.parse(req.query);
    const managerId = req.user!._id;

    const scopeMap = await resolveManagerEmployeeScope(managerId);
    const baseUserIds = Array.from(scopeMap.keys()).map((id) => new Types.ObjectId(id));

    const team = await queryAndFilterEmployees({
      baseUserIds,
      scopeMap,
      status: query.status,
      employmentType: query.employmentType,
      relationship: query.relationship,
      search: query.search,
      sortBy: 'fullName',
      sortOrder: 'asc',
    });

    let directReportsCount = 0;
    let projectMembersCount = 0;
    let bothCount = 0;
    for (const ctx of scopeMap.values()) {
      if (ctx.isDirectReport) directReportsCount++;
      if (ctx.isProjectMember) projectMembersCount++;
      if (ctx.isDirectReport && ctx.isProjectMember) bothCount++;
    }

    res.status(200).json({
      success: true,
      data: {
        team,
        total: team.length,
        summary: {
          totalUnique: scopeMap.size,
          directReportsCount,
          projectMembersCount,
          bothCount,
        },
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/employees/:id
 * Object-level authorized employee profile retrieval.
 * - ADMIN / HR_MANAGER: any employee (404 EMPLOYEE_NOT_FOUND if nonexistent)
 * - MANAGER: self, direct reports, or active members of projects where viewer is Primary PM
 * - EMPLOYEE: self only
 * For non-Admin/non-HR callers, nonexistent and unauthorized IDs return identical
 * 403 FORBIDDEN responses to prevent user existence enumeration.
 */
export const getEmployeeById = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const rawId = req.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!id || !isValidObjectId(id)) {
      throw new AppError('Invalid employee identifier format', 400, 'INVALID_ID');
    }

    const actor = req.user!;
    const isAdminOrHr = actor.globalRole === 'ADMIN' || actor.globalRole === 'HR_MANAGER';

    let targetUser: IUserDocument | null = await User.findById(id);
    let profile: IEmployeeProfileDocument | null = null;

    if (targetUser) {
      profile = await EmployeeProfile.findOne({ userId: targetUser._id });
    } else {
      profile = await EmployeeProfile.findById(id);
      if (profile) {
        targetUser = await User.findById(profile.userId);
      }
    }

    if (!targetUser) {
      if (isAdminOrHr) {
        throw new AppError('Employee not found', 404, 'EMPLOYEE_NOT_FOUND');
      }
      throw new AppError(
        'You do not have permission to view this employee profile',
        403,
        'FORBIDDEN'
      );
    }

    const isSelf = targetUser._id.equals(actor._id);
    const isDirectReportingManager =
      actor.globalRole === 'MANAGER' &&
      Boolean(profile?.reportingManagerId && profile.reportingManagerId.equals(actor._id));

    let managerContext: EmployeeRelationshipContext | undefined;
    let isManagedProjectMember = false;

    if (actor.globalRole === 'MANAGER' && !isSelf) {
      const managedProjects = await Project.find({ primaryManagerId: actor._id })
        .select('_id name key')
        .lean();

      const sharedManagedProjects: ManagedProjectSummary[] = [];
      if (managedProjects.length > 0) {
        const activeSharedMemberships = await ProjectMembership.find({
          userId: targetUser._id,
          projectId: { $in: managedProjects.map((p) => p._id) },
          status: 'ACTIVE',
        })
          .select('projectId')
          .lean();

        const sharedProjectIds = new Set(
          activeSharedMemberships.map((m) => m.projectId.toString())
        );
        for (const p of managedProjects) {
          if (sharedProjectIds.has(p._id.toString())) {
            sharedManagedProjects.push({
              _id: p._id.toString(),
              name: p.name,
              key: p.key,
            });
          }
        }
      }

      isManagedProjectMember = sharedManagedProjects.length > 0;
      if (isDirectReportingManager || isManagedProjectMember) {
        managerContext = {
          isDirectReport: isDirectReportingManager,
          isProjectMember: isManagedProjectMember,
          managedProjects: sharedManagedProjects,
        };
      }
    }

    if (!isAdminOrHr && !isSelf && !isDirectReportingManager && !isManagedProjectMember) {
      throw new AppError(
        'You do not have permission to view this employee profile',
        403,
        'FORBIDDEN'
      );
    }

    const [, projectMemberships] = await Promise.all([
      profile
        ? profile.populate('reportingManagerId', 'fullName email avatarUrl globalRole isActive')
        : Promise.resolve(null),
      getAuthorizedProjectMembershipsForViewer(targetUser._id, actor),
    ]);

    res.status(200).json({
      success: true,
      data: {
        user: toUserProfile(targetUser),
        employeeProfile: profile ? toEmployeeProfileResponse(profile) : null,
        projectMemberships,
        ...(managerContext ? { relationshipContext: managerContext } : {}),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Shared mutation helper for updating employee profile fields, role, active status,
 * and reporting manager while enforcing strict RBAC, deadlock-free manager coordination,
 * transactional/compensating consistency, and audit logging.
 */
const applyEmployeeUpdates = async (
  req: Request,
  rawTargetId: string | string[] | undefined,
  updates: {
    fullName?: string;
    globalRole?: 'ADMIN' | 'HR_MANAGER' | 'MANAGER' | 'EMPLOYEE';
    isActive?: boolean;
    reportingManagerId?: string | null;
    joiningDate?: string | null;
    employmentType?: 'FULL_TIME' | 'PART_TIME' | 'CONTRACT' | 'INTERN';
  }
): Promise<{ user: IUserDocument; profile: IEmployeeProfileDocument | null }> => {
  const actor = req.user!;

  // Initial lookup strictly to identify all relevant user/manager lock keys.
  // Authoritative state is re-fetched fresh inside the lock and transaction session.
  const peeked = await resolveTargetUserAndProfile(rawTargetId);
  const lockIds: Array<string | Types.ObjectId | null | undefined> = [
    peeked.targetUser._id,
    peeked.profile?.reportingManagerId,
    updates.reportingManagerId,
  ];

  const { updatedResult, deactivatedUserId } = await withManagerLock(lockIds, async () => {
    let targetUserId: Types.ObjectId | null = null;
    let existingProfileIdForRollback: Types.ObjectId | null = null;
    let userSnapshot: {
      fullName: string;
      globalRole: IUser['globalRole'];
      isActive: boolean;
      managerAssignmentVersion: number;
    } | null = null;
    let profileSnapshot: {
      reportingManagerId: Types.ObjectId | null;
      joiningDate: Date | null;
      employmentStatus: 'ACTIVE' | 'INACTIVE';
      employmentType: 'FULL_TIME' | 'PART_TIME' | 'CONTRACT' | 'INTERN';
    } | null = null;

    let userSaved = false;
    let createdProfileId: Types.ObjectId | null = null;
    let profileSaved = false;
    const createdAuditIds: Types.ObjectId[] = [];
    let pendingDeactivatedUserId: string | null = null;

    let txResult: { user: IUserDocument; profile: IEmployeeProfileDocument | null };

    try {
      txResult = await withTransaction(async (session) => {
        // Reset per-attempt standalone rollback state in case replica-set retries
        userSaved = false;
        createdProfileId = null;
        profileSaved = false;
        createdAuditIds.length = 0;
        pendingDeactivatedUserId = null;

        const sessionOpts = session ? { session } : {};

        const { targetUser, profile: existingProfile } = await resolveTargetUserAndProfile(
          rawTargetId,
          session
        );
        targetUserId = targetUser._id;
        existingProfileIdForRollback = existingProfile ? existingProfile._id : null;

        // HR_MANAGER restrictions: cannot modify ADMIN or HR_MANAGER accounts
        if (actor.globalRole === 'HR_MANAGER') {
          if (targetUser.globalRole === 'ADMIN' || targetUser.globalRole === 'HR_MANAGER') {
            throw new AppError(
              'HR Managers cannot modify Administrator or HR Manager accounts',
              403,
              'FORBIDDEN'
            );
          }
        }

        // Role mutation checks
        if (updates.globalRole !== undefined && updates.globalRole !== targetUser.globalRole) {
          if (actor.globalRole !== 'ADMIN') {
            throw new AppError('Only an Administrator can change user roles', 403, 'FORBIDDEN');
          }
          if (targetUser._id.equals(actor._id)) {
            throw new AppError(
              'You cannot change your own global role',
              403,
              'SELF_ROLE_CHANGE_FORBIDDEN'
            );
          }
          if (targetUser.globalRole === 'ADMIN' || updates.globalRole === 'ADMIN') {
            throw new AppError(
              'Administrator roles cannot be modified or assigned through this endpoint',
              403,
              'FORBIDDEN'
            );
          }
        }

        // Active status mutation checks
        if (updates.isActive !== undefined && updates.isActive !== targetUser.isActive) {
          if (targetUser._id.equals(actor._id)) {
            throw new AppError('You cannot deactivate your own account', 400, 'CANNOT_DEACTIVATE_SELF');
          }
          if (targetUser.globalRole === 'ADMIN') {
            throw new AppError('Administrator accounts cannot be deactivated here', 403, 'FORBIDDEN');
          }
        }

        // Manager demotion and deactivation restriction (evaluated inside the transaction session):
        // A MANAGER cannot be demoted or deactivated while holding direct reports or managing projects.
        const isDemotingManager =
          targetUser.globalRole === 'MANAGER' &&
          updates.globalRole !== undefined &&
          updates.globalRole !== 'MANAGER';
        const isDeactivatingUser = updates.isActive === false && targetUser.isActive === true;

        if (isDemotingManager || isDeactivatingUser) {
          const [directReportsCount, managedProjects] = await Promise.all([
            EmployeeProfile.countDocuments({ reportingManagerId: targetUser._id }).session(
              session ?? null
            ),
            Project.find({ primaryManagerId: targetUser._id })
              .select('key name')
              .session(session ?? null)
              .lean(),
          ]);

          if (directReportsCount > 0 || managedProjects.length > 0) {
            const actionPhrase =
              isDemotingManager && isDeactivatingUser
                ? 'demote or deactivate'
                : isDemotingManager
                ? 'demote'
                : 'deactivate';

            const reasons: string[] = [];
            if (directReportsCount > 0) {
              reasons.push(
                `${directReportsCount} direct report${directReportsCount === 1 ? '' : 's'} (must be reassigned by Admin or HR Manager)`
              );
            }
            if (managedProjects.length > 0) {
              const projectKeys = managedProjects.map((p) => p.key).join(', ');
              reasons.push(
                `${managedProjects.length} managed project${managedProjects.length === 1 ? '' : 's'} (${projectKeys}; Primary Project Manager must be reassigned by Admin)`
              );
            }

            throw new AppError(
              `Cannot ${actionPhrase} Manager while they still have ${reasons.join(' and ')}.`,
              409,
              'MANAGER_REASSIGNMENT_REQUIRED',
              {
                directReportsCount,
                managedProjectsCount: managedProjects.length,
                managedProjectKeys: managedProjects.map((p) => p.key),
              }
            );
          }
        }

        // Reporting manager validation (also inside the transaction session)
        let resolvedReportingManagerId: Types.ObjectId | null | undefined = undefined;
        if (updates.reportingManagerId !== undefined) {
          if (targetUser.globalRole === 'ADMIN' && !existingProfile) {
            throw new AppError(
              'Reporting manager relationships do not apply to Administrator accounts without an employee profile',
              400,
              'INVALID_TARGET_USER'
            );
          }
          resolvedReportingManagerId = await validateReportingManagerAssignment(
            targetUser._id,
            updates.reportingManagerId,
            session
          );
        }

        const previousRole = targetUser.globalRole;
        const previousActive = targetUser.isActive;
        const previousVersion = targetUser.managerAssignmentVersion ?? 0;
        const previousManagerId = existingProfile?.reportingManagerId
          ? existingProfile.reportingManagerId.toString()
          : null;

        // Capture pre-mutation snapshots for standalone compensating rollback
        userSnapshot = {
          fullName: targetUser.fullName,
          globalRole: targetUser.globalRole,
          isActive: targetUser.isActive,
          managerAssignmentVersion: previousVersion,
        };
        profileSnapshot = existingProfile
          ? {
              reportingManagerId: existingProfile.reportingManagerId,
              joiningDate: existingProfile.joiningDate,
              employmentStatus: existingProfile.employmentStatus,
              employmentType: existingProfile.employmentType,
            }
          : null;

        // Apply User updates via atomic conditional guard on role, active status, and guard version
        const userSetFields: Record<string, unknown> = {};
        if (updates.fullName !== undefined) {
          userSetFields.fullName = updates.fullName;
        }
        if (updates.globalRole !== undefined) {
          userSetFields.globalRole = updates.globalRole;
        }
        if (updates.isActive !== undefined) {
          userSetFields.isActive = updates.isActive;
        }

        const updatedUser = await User.findOneAndUpdate(
          {
            _id: targetUser._id,
            globalRole: previousRole,
            isActive: previousActive,
            ...managerVersionFilter(previousVersion),
          },
          {
            ...(Object.keys(userSetFields).length > 0 ? { $set: userSetFields } : {}),
            $inc: { managerAssignmentVersion: 1 },
          },
          {
            returnDocument: 'after',
            runValidators: true,
            ...sessionOpts,
          }
        );

        if (!updatedUser) {
          throw new AppError(
            'Concurrent modification detected on employee account. Please retry.',
            409,
            'CONFLICT'
          );
        }
        userSaved = true;

        // Standalone defense-in-depth post-write re-check against external relationship writes
        if (!session && (isDemotingManager || isDeactivatingUser)) {
          const [postReportsCount, postProjects] = await Promise.all([
            EmployeeProfile.countDocuments({ reportingManagerId: updatedUser._id }),
            Project.find({ primaryManagerId: updatedUser._id }).select('key').lean(),
          ]);
          if (postReportsCount > 0 || postProjects.length > 0) {
            throw new AppError(
              'Concurrent reporting or project manager assignment detected. Reassign relationships before demoting or deactivating Manager.',
              409,
              'MANAGER_REASSIGNMENT_REQUIRED'
            );
          }
        }

        let profile = existingProfile;
        // Ensure non-Admin has a profile if profile fields are being updated
        if (
          !profile &&
          updatedUser.globalRole !== 'ADMIN' &&
          (resolvedReportingManagerId !== undefined ||
            updates.joiningDate !== undefined ||
            updates.employmentType !== undefined ||
            updates.isActive !== undefined)
        ) {
          profile = await createEmployeeProfileWithCodeRetry(
            {
              userId: updatedUser._id,
              reportingManagerId: resolvedReportingManagerId ?? null,
              joiningDate:
                updates.joiningDate === undefined
                  ? updatedUser.createdAt ?? new Date()
                  : updates.joiningDate === null
                  ? null
                  : new Date(updates.joiningDate),
              employmentStatus:
                updates.isActive !== undefined
                  ? updates.isActive
                    ? 'ACTIVE'
                    : 'INACTIVE'
                  : updatedUser.isActive
                  ? 'ACTIVE'
                  : 'INACTIVE',
              employmentType: updates.employmentType ?? 'FULL_TIME',
            },
            session
          );
          createdProfileId = profile._id;
        } else if (profile) {
          if (resolvedReportingManagerId !== undefined) {
            profile.reportingManagerId = resolvedReportingManagerId;
          }
          if (updates.joiningDate !== undefined) {
            profile.joiningDate = updates.joiningDate ? new Date(updates.joiningDate) : null;
          }
          if (updates.employmentType !== undefined) {
            profile.employmentType = updates.employmentType;
          }
          if (updates.isActive !== undefined) {
            profile.employmentStatus = updates.isActive ? 'ACTIVE' : 'INACTIVE';
          }
          await profile.save(sessionOpts);
          profileSaved = true;
        }

        // Standalone defense-in-depth post-write re-check when assigning a reporting manager
        if (!session && resolvedReportingManagerId) {
          const managerStillEligible = await User.exists({
            _id: resolvedReportingManagerId,
            globalRole: 'MANAGER',
            isActive: true,
          });
          if (!managerStillEligible) {
            throw new AppError(
              'Designated reporting manager was concurrently demoted or deactivated. Please retry.',
              409,
              'MANAGER_CONCURRENCY_CONFLICT'
            );
          }
        }

        // Record audit events inside the same transaction/operation unit
        if (updates.globalRole !== undefined && updates.globalRole !== previousRole) {
          const [auditDoc] = await HrAuditLog.create(
            [
              {
                actorId: actor._id,
                targetUserId: updatedUser._id,
                action: 'USER_ROLE_CHANGED',
                entityType: 'USER',
                entityId: updatedUser._id,
                metadata: {
                  previousRole,
                  newRole: updatedUser.globalRole,
                },
              },
            ],
            sessionOpts
          );
          createdAuditIds.push(auditDoc._id);
        }

        if (updates.isActive !== undefined && updates.isActive !== previousActive) {
          const [auditDoc] = await HrAuditLog.create(
            [
              {
                actorId: actor._id,
                targetUserId: updatedUser._id,
                action: updates.isActive ? 'USER_REACTIVATED' : 'USER_DEACTIVATED',
                entityType: 'USER',
                entityId: updatedUser._id,
                metadata: {
                  previousIsActive: previousActive,
                  newIsActive: updates.isActive,
                },
              },
            ],
            sessionOpts
          );
          createdAuditIds.push(auditDoc._id);
        }

        if (resolvedReportingManagerId !== undefined && profile) {
          const newManagerIdStr = resolvedReportingManagerId
            ? resolvedReportingManagerId.toString()
            : null;
          if (newManagerIdStr !== previousManagerId) {
            const [auditDoc] = await HrAuditLog.create(
              [
                {
                  actorId: actor._id,
                  targetUserId: updatedUser._id,
                  action:
                    previousManagerId === null
                      ? 'REPORTING_MANAGER_ASSIGNED'
                      : 'REPORTING_MANAGER_CHANGED',
                  entityType: 'EMPLOYEE_PROFILE',
                  entityId: profile._id,
                  metadata: {
                    previousManagerId,
                    newManagerId: newManagerIdStr,
                  },
                },
              ],
              sessionOpts
            );
            createdAuditIds.push(auditDoc._id);
          }
        }

        // Log non-role/non-status profile metadata updates when fields actually changed
        const profileChangedFields: string[] = [];
        const profileChanges: Record<string, { from: unknown; to: unknown }> = {};

        if (updates.fullName !== undefined && updates.fullName !== userSnapshot.fullName) {
          profileChangedFields.push('fullName');
          profileChanges.fullName = { from: userSnapshot.fullName, to: updates.fullName };
        }
        if (profile) {
          const prevJoining = profileSnapshot?.joiningDate
            ? profileSnapshot.joiningDate.toISOString()
            : null;
          const nextJoining = profile.joiningDate ? profile.joiningDate.toISOString() : null;
          if (updates.joiningDate !== undefined && nextJoining !== prevJoining) {
            profileChangedFields.push('joiningDate');
            profileChanges.joiningDate = { from: prevJoining, to: nextJoining };
          }
          if (
            updates.employmentType !== undefined &&
            profile.employmentType !== profileSnapshot?.employmentType
          ) {
            profileChangedFields.push('employmentType');
            profileChanges.employmentType = {
              from: profileSnapshot?.employmentType ?? null,
              to: profile.employmentType,
            };
          }
        }

        if (profileChangedFields.length > 0) {
          const [auditDoc] = await HrAuditLog.create(
            [
              {
                actorId: actor._id,
                targetUserId: updatedUser._id,
                action: 'EMPLOYEE_PROFILE_UPDATED',
                entityType: profile ? 'EMPLOYEE_PROFILE' : 'USER',
                entityId: profile ? profile._id : updatedUser._id,
                metadata: {
                  changedFields: profileChangedFields,
                  changes: profileChanges,
                },
              },
            ],
            sessionOpts
          );
          createdAuditIds.push(auditDoc._id);
        }

        if (
          updates.isActive !== undefined &&
          updates.isActive !== previousActive &&
          !updates.isActive
        ) {
          pendingDeactivatedUserId = updatedUser._id.toString();
        }

        return { user: updatedUser, profile };
      });
    } catch (txError) {
      const supportsTx = await checkTransactionSupport();
      if (!supportsTx) {
        if (createdAuditIds.length > 0) {
          try {
            await HrAuditLog.deleteMany({ _id: { $in: createdAuditIds } });
          } catch (rollbackErr) {
            console.error(
              'Employee update compensation rollback (audit logs) failed:',
              (rollbackErr as Error).message
            );
          }
        }

        if (createdProfileId) {
          try {
            await EmployeeProfile.deleteOne({ _id: createdProfileId });
          } catch (rollbackErr) {
            console.error(
              'Employee update compensation rollback (delete created profile) failed:',
              (rollbackErr as Error).message
            );
          }
        } else if (profileSaved && existingProfileIdForRollback && profileSnapshot) {
          try {
            await EmployeeProfile.updateOne(
              { _id: existingProfileIdForRollback },
              { $set: profileSnapshot }
            );
          } catch (rollbackErr) {
            console.error(
              'Employee update compensation rollback (restore profile) failed:',
              (rollbackErr as Error).message
            );
          }
        }

        if (userSaved && targetUserId && userSnapshot) {
          try {
            await User.updateOne({ _id: targetUserId }, { $set: userSnapshot });
          } catch (rollbackErr) {
            console.error(
              'Employee update compensation rollback (restore user) failed:',
              (rollbackErr as Error).message
            );
          }
        }
      }
      throw txError;
    }

    return { updatedResult: txResult, deactivatedUserId: pendingDeactivatedUserId };
  });

  // Immediately terminate active Socket.IO sessions after deactivation commits
  if (deactivatedUserId) {
    disconnectUserSockets(deactivatedUserId);
  }

  if (updatedResult.profile) {
    await updatedResult.profile.populate(
      'reportingManagerId',
      'fullName email avatarUrl globalRole isActive'
    );
  }

  return updatedResult;
};

/**
 * PATCH /api/v1/employees/:id
 * Admin or HR_MANAGER updates an employee profile, reporting manager, status, or (Admin-only) role.
 */
export const updateEmployee = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const validated = updateEmployeeSchema.parse(req.body);
    const updated = await applyEmployeeUpdates(req, req.params.id, validated);

    res.status(200).json({
      success: true,
      data: {
        user: toUserProfile(updated.user),
        employeeProfile: updated.profile ? toEmployeeProfileResponse(updated.profile) : null,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/v1/employees/:id/reporting-manager
 * Admin or HR_MANAGER assigns or changes an employee's reporting manager.
 */
export const assignReportingManager = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const validated = assignReportingManagerSchema.parse(req.body);
    const updated = await applyEmployeeUpdates(req, req.params.id, {
      reportingManagerId: validated.reportingManagerId,
    });

    res.status(200).json({
      success: true,
      data: {
        user: toUserProfile(updated.user),
        employeeProfile: updated.profile ? toEmployeeProfileResponse(updated.profile) : null,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/employees/audit-logs
 * Admin or HR_MANAGER retrieves organization-wide HR audit logs.
 */
export const listHrAuditLogs = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const query = listHrAuditLogsQuerySchema.parse(req.query);

    const filter: Record<string, unknown> = {};
    if (query.targetUserId) {
      filter.targetUserId = query.targetUserId;
    }
    if (query.action) {
      filter.action = query.action;
    }

    const page = query.page ?? 1;
    const limit = query.limit ?? 30;
    const skip = (page - 1) * limit;

    const [logs, total] = await Promise.all([
      HrAuditLog.find(filter)
        .populate('actorId', 'fullName email globalRole')
        .populate('targetUserId', 'fullName email globalRole')
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit),
      HrAuditLog.countDocuments(filter),
    ]);

    res.status(200).json({
      success: true,
      data: {
        auditLogs: logs.map(toHrAuditLogResponse),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit) || 1,
        },
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};
