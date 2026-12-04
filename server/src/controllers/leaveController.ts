import { Request, Response, NextFunction } from 'express';
import { isValidObjectId, Types } from 'mongoose';
import { AppError } from '../errors/AppError';
import { EmployeeProfile } from '../models/EmployeeProfile';
import { HrAuditLog } from '../models/HrAuditLog';
import {
  ILeaveRequestDocument,
  LeaveRequest,
} from '../models/LeaveRequest';
import { IUserDocument, User } from '../models/User';
import { escapeRegex } from '../services/attendanceService';
import {
  calculateLeaveDuration,
  LEAVE_POPULATE_FIELDS,
  reconcileInactivePendingApprovers,
  resolveLeaveApprover,
  serializeLeaveList,
  syncInactivePendingApprover,
} from '../services/leaveService';
import { withManagerLock } from '../utils/managerLock';
import { checkTransactionSupport, withTransaction } from '../utils/transaction';
import {
  applyLeaveSchema,
  approveLeaveSchema,
  cancelLeaveSchema,
  listLeaveQuerySchema,
  myLeaveQuerySchema,
  overrideLeaveSchema,
  pendingLeaveQuerySchema,
  rejectLeaveSchema,
  withdrawLeaveSchema,
} from '../validations/leave';

const parseObjectIdOrThrow = (raw: string | string[] | undefined, label = 'identifier'): Types.ObjectId => {
  const id = Array.isArray(raw) ? raw[0] : raw;
  if (!id || !isValidObjectId(id)) {
    throw new AppError(`Invalid ${label} format`, 400, 'INVALID_ID');
  }
  return new Types.ObjectId(id);
};

const assertSelfServiceLeaveOwnership = (req: Request, actorId: Types.ObjectId): void => {
  const param = req.query.employeeId;
  if (param === undefined) return;
  const values = Array.isArray(param) ? param : [param];
  const actorStr = actorId.toString();
  for (const val of values) {
    if (typeof val !== 'string' || (val.trim().length > 0 && val !== actorStr)) {
      throw new AppError(
        'You can only access your own personal leave requests',
        403,
        'FORBIDDEN'
      );
    }
  }
};

const getDirectReportUserIds = async (managerId: Types.ObjectId): Promise<Types.ObjectId[]> => {
  const profiles = await EmployeeProfile.find({ reportingManagerId: managerId })
    .select('userId')
    .lean();
  return profiles.map((p) => p.userId);
};

const assertPendingApproverAuthorized = (
  actor: Pick<IUserDocument, '_id' | 'globalRole'>,
  leaveDoc: ILeaveRequestDocument,
  isDirectReport: boolean
): void => {
  if (leaveDoc.employeeId.equals(actor._id)) {
    throw new AppError(
      'You cannot approve or reject your own leave request',
      403,
      'SELF_APPROVAL_FORBIDDEN'
    );
  }

  if (actor.globalRole === 'MANAGER') {
    if (leaveDoc.assignedApproverRole !== 'MANAGER' || !isDirectReport) {
      throw new AppError(
        'Managers can only approve or reject pending leave requests for their direct reports',
        403,
        'FORBIDDEN'
      );
    }
    return;
  }

  if (actor.globalRole === 'HR_MANAGER') {
    if (leaveDoc.applicantRole === 'HR_MANAGER') {
      throw new AppError(
        'Only Administrators can approve or reject HR Manager leave requests',
        403,
        'FORBIDDEN'
      );
    }
    if (leaveDoc.assignedApproverRole !== 'HR_MANAGER') {
      throw new AppError(
        'Requests assigned to an active Reporting Manager cannot be approved before Manager review (use override after a decision if needed)',
        403,
        'FORBIDDEN'
      );
    }
    return;
  }

  if (actor.globalRole === 'ADMIN') {
    return;
  }

  throw new AppError('You do not have permission to perform this action', 403, 'FORBIDDEN');
};

/**
 * POST /api/v1/leave
 * EMPLOYEE, MANAGER, or HR_MANAGER submits a new leave request. ADMIN is excluded.
 */
export const applyLeave = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const actor = req.user!;
    if (actor.globalRole === 'ADMIN') {
      throw new AppError(
        'Administrator accounts do not apply for or maintain leave requests through this module',
        403,
        'ADMIN_LEAVE_NOT_SUPPORTED'
      );
    }
    const applicantRole: 'EMPLOYEE' | 'MANAGER' | 'HR_MANAGER' = actor.globalRole;

    const validated = applyLeaveSchema.parse(req.body);
    const calc = await calculateLeaveDuration(
      validated.startDate,
      validated.endDate,
      validated.durationType
    );

    const createdDoc = await withManagerLock([`leave:${actor._id.toString()}`], async () => {
      let createdLeaveId: Types.ObjectId | null = null;
      const createdAuditIds: Types.ObjectId[] = [];

      try {
        return await withTransaction(async (session) => {
          createdLeaveId = null;
          createdAuditIds.length = 0;
          const sessionOpts = session ? { session } : {};

          const profile = await EmployeeProfile.findOne({ userId: actor._id }).session(
            session ?? null
          );
          if (!profile || profile.employmentStatus !== 'ACTIVE') {
            throw new AppError(
              'Active employee profile required to submit leave requests',
              403,
              'PROFILE_INACTIVE'
            );
          }

          // Check date-range overlap with any PENDING or APPROVED request for this employee
          const overlapping = await LeaveRequest.findOne({
            employeeId: actor._id,
            status: { $in: ['PENDING', 'APPROVED'] },
            startDate: { $lte: validated.endDate },
            endDate: { $gte: validated.startDate },
          }).session(session ?? null);

          if (overlapping) {
            throw new AppError(
              `Leave dates overlap with an existing ${overlapping.status.toLowerCase()} leave request (${overlapping.startDate} to ${overlapping.endDate})`,
              409,
              'OVERLAPPING_LEAVE_REQUEST'
            );
          }

          const approver = await resolveLeaveApprover(actor, profile, session);

          let saved: ILeaveRequestDocument;
          try {
            const [doc] = await LeaveRequest.create(
              [
                {
                  employeeId: actor._id,
                  applicantRole,
                  leaveType: validated.leaveType,
                  startDate: validated.startDate,
                  endDate: validated.endDate,
                  durationType: validated.durationType,
                  totalLeaveDays: calc.totalLeaveDays,
                  eligibleDates: calc.eligibleDates,
                  scheduleSnapshot: calc.scheduleSnapshot,
                  reason: validated.reason,
                  status: 'PENDING',
                  isActiveOverlap: true,
                  assignedApproverId: approver.assignedApproverId,
                  assignedApproverRole: approver.assignedApproverRole,
                },
              ],
              sessionOpts
            );
            saved = doc;
            createdLeaveId = doc._id;
          } catch (err: unknown) {
            const mongoErr = err as { code?: number };
            if (mongoErr?.code === 11000) {
              throw new AppError(
                'Leave dates overlap with an existing pending or approved leave request',
                409,
                'OVERLAPPING_LEAVE_REQUEST'
              );
            }
            throw err;
          }

          const [submitAudit] = await HrAuditLog.create(
            [
              {
                actorId: actor._id,
                targetUserId: actor._id,
                action: 'LEAVE_REQUEST_SUBMITTED',
                entityType: 'LEAVE_REQUEST',
                entityId: saved._id,
                metadata: {
                  newStatus: 'PENDING',
                  leaveType: saved.leaveType,
                  durationType: saved.durationType,
                  startDate: saved.startDate,
                  endDate: saved.endDate,
                  totalLeaveDays: saved.totalLeaveDays,
                  assignedApproverId: approver.assignedApproverId?.toString() ?? null,
                  assignedApproverRole: approver.assignedApproverRole,
                  reassignedFromInactiveManager: approver.reassignedFromInactiveManager,
                },
              },
            ],
            sessionOpts
          );
          createdAuditIds.push(submitAudit._id);

          if (approver.reassignedFromInactiveManager) {
            const [reassignAudit] = await HrAuditLog.create(
              [
                {
                  actorId: actor._id,
                  targetUserId: actor._id,
                  action: 'LEAVE_APPROVER_REASSIGNED',
                  entityType: 'LEAVE_REQUEST',
                  entityId: saved._id,
                  metadata: {
                    previousApproverId: profile.reportingManagerId?.toString() ?? null,
                    newApproverRole: approver.assignedApproverRole,
                    reason: 'Assigned reporting manager is inactive or no longer eligible',
                  },
                },
              ],
              sessionOpts
            );
            createdAuditIds.push(reassignAudit._id);
          }

          return saved;
        });
      } catch (txError) {
        const supportsTx = await checkTransactionSupport();
        if (!supportsTx) {
          if (createdAuditIds.length > 0) {
            await HrAuditLog.deleteMany({ _id: { $in: createdAuditIds } }).catch(() => {});
          }
          if (createdLeaveId) {
            await LeaveRequest.deleteOne({ _id: createdLeaveId }).catch(() => {});
          }
        }
        throw txError;
      }
    });

    await createdDoc.populate(LEAVE_POPULATE_FIELDS);
    const [serialized] = await serializeLeaveList([createdDoc]);

    res.status(201).json({
      success: true,
      data: {
        leaveRequest: serialized,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/leave/me
 * Returns authenticated non-Admin user's own leave requests.
 */
export const getMyLeaveRequests = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const actor = req.user!;
    if (actor.globalRole === 'ADMIN') {
      throw new AppError(
        'Administrator accounts do not maintain personal leave requests',
        403,
        'ADMIN_LEAVE_NOT_SUPPORTED'
      );
    }

    assertSelfServiceLeaveOwnership(req, actor._id);
    const query = myLeaveQuerySchema.parse(req.query);

    const filter: Record<string, unknown> = { employeeId: actor._id };
    if (query.status) filter.status = query.status;
    if (query.leaveType) filter.leaveType = query.leaveType;
    if (query.startDate) filter.endDate = { $gte: query.startDate };
    if (query.endDate) filter.startDate = { $lte: query.endDate };

    const total = await LeaveRequest.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(total / query.limit));
    const skip = (query.page - 1) * query.limit;

    const docs = await LeaveRequest.find(filter)
      .populate(LEAVE_POPULATE_FIELDS)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit);

    const leaveRequests = await serializeLeaveList(docs);

    res.status(200).json({
      success: true,
      data: {
        leaveRequests,
        pagination: {
          page: query.page,
          limit: query.limit,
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
 * GET /api/v1/leave/pending
 * Returns eligible pending leave requests awaiting review by MANAGER, HR_MANAGER, or ADMIN.
 */
export const getPendingLeaveRequests = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const actor = req.user!;
    if (actor.globalRole === 'EMPLOYEE') {
      throw new AppError('Employees cannot review team or organization leave requests', 403, 'FORBIDDEN');
    }

    const query = pendingLeaveQuerySchema.parse(req.query);
    const filter: Record<string, unknown> = { status: 'PENDING' };
    if (query.leaveType) filter.leaveType = query.leaveType;

    if (actor.globalRole === 'MANAGER') {
      const directReportIds = await getDirectReportUserIds(actor._id);
      if (directReportIds.length === 0) {
        res.status(200).json({
          success: true,
          data: {
            leaveRequests: [],
            pagination: { page: query.page, limit: query.limit, total: 0, totalPages: 1 },
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }
      filter.employeeId = { $in: directReportIds, $ne: actor._id };
      filter.assignedApproverRole = 'MANAGER';
    } else if (actor.globalRole === 'HR_MANAGER') {
      await reconcileInactivePendingApprovers(actor._id);
      if (query.scope === 'ALL') {
        filter.applicantRole = { $ne: 'ADMIN' };
      } else {
        filter.assignedApproverRole = 'HR_MANAGER';
        filter.applicantRole = { $ne: 'HR_MANAGER' };
        filter.employeeId = { $ne: actor._id };
      }
    } else if (actor.globalRole === 'ADMIN') {
      await reconcileInactivePendingApprovers(actor._id);
      filter.employeeId = { $ne: actor._id };
    }

    const total = await LeaveRequest.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(total / query.limit));
    const skip = (query.page - 1) * query.limit;

    const docs = await LeaveRequest.find(filter)
      .populate(LEAVE_POPULATE_FIELDS)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit);

    const leaveRequests = await serializeLeaveList(docs);

    res.status(200).json({
      success: true,
      data: {
        leaveRequests,
        pagination: {
          page: query.page,
          limit: query.limit,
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
 * GET /api/v1/leave
 * MANAGER (direct reports only), HR_MANAGER (org-wide), or ADMIN (org-wide) listing.
 */
export const listLeaveRequests = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const actor = req.user!;
    if (actor.globalRole === 'EMPLOYEE') {
      throw new AppError('Employees must access personal leave via /api/v1/leave/me', 403, 'FORBIDDEN');
    }

    const query = listLeaveQuerySchema.parse(req.query);
    const filter: Record<string, unknown> = {};

    let allowedEmployeeIds: Types.ObjectId[] | null = null;
    if (actor.globalRole === 'MANAGER') {
      allowedEmployeeIds = await getDirectReportUserIds(actor._id);
      if (
        query.employeeId &&
        !allowedEmployeeIds.some((id) => id.equals(query.employeeId!))
      ) {
        throw new AppError(
          'Managers can only view leave requests for their direct reports',
          403,
          'FORBIDDEN'
        );
      }
      if (allowedEmployeeIds.length === 0) {
        res.status(200).json({
          success: true,
          data: {
            leaveRequests: [],
            pagination: { page: query.page, limit: query.limit, total: 0, totalPages: 1 },
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }
      filter.employeeId = { $in: allowedEmployeeIds };
    } else {
      await reconcileInactivePendingApprovers(actor._id);
    }

    if (query.employeeId) {
      filter.employeeId = new Types.ObjectId(query.employeeId);
    }
    if (query.status) filter.status = query.status;
    if (query.leaveType) filter.leaveType = query.leaveType;
    if (query.awaitingRole) filter.assignedApproverRole = query.awaitingRole;
    if (query.startDate) filter.endDate = { $gte: query.startDate };
    if (query.endDate) filter.startDate = { $lte: query.endDate };

    if (query.search && query.search.length > 0) {
      const regex = new RegExp(escapeRegex(query.search), 'i');
      const [matchedUsers, matchedProfiles] = await Promise.all([
        User.find({ $or: [{ fullName: regex }, { email: regex }] }).select('_id').lean(),
        EmployeeProfile.find({ employeeCode: regex }).select('userId').lean(),
      ]);
      const matchedIdSet = new Set<string>();
      for (const u of matchedUsers) matchedIdSet.add(u._id.toString());
      for (const p of matchedProfiles) matchedIdSet.add(p.userId.toString());

      const finalIds = Array.from(matchedIdSet)
        .filter((idStr) => {
          if (query.employeeId && idStr !== query.employeeId) return false;
          if (allowedEmployeeIds && !allowedEmployeeIds.some((aid) => aid.toString() === idStr)) {
            return false;
          }
          return true;
        })
        .map((idStr) => new Types.ObjectId(idStr));

      if (finalIds.length === 0) {
        res.status(200).json({
          success: true,
          data: {
            leaveRequests: [],
            pagination: { page: query.page, limit: query.limit, total: 0, totalPages: 1 },
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }
      filter.employeeId = { $in: finalIds };
    }

    const total = await LeaveRequest.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(total / query.limit));
    const skip = (query.page - 1) * query.limit;

    const docs = await LeaveRequest.find(filter)
      .populate(LEAVE_POPULATE_FIELDS)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit);

    const leaveRequests = await serializeLeaveList(docs);

    res.status(200).json({
      success: true,
      data: {
        leaveRequests,
        pagination: {
          page: query.page,
          limit: query.limit,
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
 * GET /api/v1/leave/:id
 * Retrieves a single leave request strictly within permitted role/relationship scope.
 * Returns consistent 403 for both nonexistent and out-of-scope IDs to non-Admin/HR users (anti-oracle).
 */
export const getLeaveRequestById = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const actor = req.user!;
    const leaveId = parseObjectIdOrThrow(req.params.id, 'leave request identifier');
    const isAdminOrHr = actor.globalRole === 'ADMIN' || actor.globalRole === 'HR_MANAGER';

    const doc = await LeaveRequest.findById(leaveId).populate(LEAVE_POPULATE_FIELDS);
    if (!doc) {
      if (isAdminOrHr) {
        throw new AppError('Leave request not found', 404, 'LEAVE_NOT_FOUND');
      }
      throw new AppError('You do not have permission to access this leave request', 403, 'FORBIDDEN');
    }

    if (!isAdminOrHr) {
      const isSelf = doc.employeeId && (doc.employeeId as any)._id
        ? (doc.employeeId as any)._id.equals(actor._id)
        : doc.employeeId.equals(actor._id);

      if (!isSelf) {
        if (actor.globalRole === 'MANAGER') {
          const empObjId =
            doc.employeeId && (doc.employeeId as any)._id
              ? (doc.employeeId as any)._id
              : doc.employeeId;
          const isDirectReport = Boolean(
            await EmployeeProfile.exists({
              userId: empObjId,
              reportingManagerId: actor._id,
            })
          );
          if (!isDirectReport) {
            throw new AppError(
              'You do not have permission to access this leave request',
              403,
              'FORBIDDEN'
            );
          }
        } else {
          throw new AppError(
            'You do not have permission to access this leave request',
            403,
            'FORBIDDEN'
          );
        }
      }
    }

    const [leaveRequest] = await serializeLeaveList([doc]);

    res.status(200).json({
      success: true,
      data: {
        leaveRequest,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

const decidePendingLeave = async (
  req: Request,
  res: Response,
  next: NextFunction,
  decision: 'APPROVED' | 'REJECTED'
): Promise<void> => {
  try {
    const actor = req.user!;
    if (actor.globalRole === 'EMPLOYEE') {
      throw new AppError('Employees cannot approve or reject leave requests', 403, 'FORBIDDEN');
    }

    const leaveId = parseObjectIdOrThrow(req.params.id, 'leave request identifier');
    let rejectionReason: string | null = null;
    if (decision === 'APPROVED') {
      approveLeaveSchema.parse(req.body ?? {});
    } else {
      const parsedReject = rejectLeaveSchema.parse(req.body);
      rejectionReason = parsedReject.rejectionReason;
    }

    const isAdminOrHr = actor.globalRole === 'ADMIN' || actor.globalRole === 'HR_MANAGER';
    const peeked = await LeaveRequest.findById(leaveId).select('employeeId');
    if (!peeked) {
      if (isAdminOrHr) {
        throw new AppError('Leave request not found', 404, 'LEAVE_NOT_FOUND');
      }
      throw new AppError('You do not have permission to review this leave request', 403, 'FORBIDDEN');
    }

    const updatedDoc = await withManagerLock(
      [`leave:${peeked.employeeId.toString()}`, `leave-req:${leaveId.toString()}`],
      async () => {
        let updated = false;
        let prevSnapshot: Record<string, unknown> | null = null;
        let createdAuditId: Types.ObjectId | null = null;

        try {
          return await withTransaction(async (session) => {
            updated = false;
            prevSnapshot = null;
            createdAuditId = null;
            const sessionOpts = session ? { session } : {};

            let current = await LeaveRequest.findById(leaveId).session(session ?? null);
            if (!current) {
              if (isAdminOrHr) {
                throw new AppError('Leave request not found', 404, 'LEAVE_NOT_FOUND');
              }
              throw new AppError(
                'You do not have permission to review this leave request',
                403,
                'FORBIDDEN'
              );
            }

            if (current.employeeId.equals(actor._id)) {
              throw new AppError(
                'You cannot approve or reject your own leave request',
                403,
                'SELF_APPROVAL_FORBIDDEN'
              );
            }

            const isDirectReport =
              actor.globalRole === 'MANAGER'
                ? Boolean(
                    await EmployeeProfile.exists({
                      userId: current.employeeId,
                      reportingManagerId: actor._id,
                    }).session(session ?? null)
                  )
                : false;

            if (actor.globalRole === 'MANAGER' && !isDirectReport) {
              throw new AppError(
                'Managers can only approve or reject pending leave requests for their direct reports',
                403,
                'FORBIDDEN'
              );
            }

            if (current.status !== 'PENDING') {
              throw new AppError(
                `Leave request cannot be ${decision.toLowerCase()} because its current status is ${current.status}`,
                409,
                'INVALID_STATE_TRANSITION'
              );
            }

            current = await syncInactivePendingApprover(current, actor._id, session);
            assertPendingApproverAuthorized(actor, current, isDirectReport);

            const now = new Date();
            prevSnapshot = {
              status: current.status,
              isActiveOverlap: current.isActiveOverlap,
              decidedByRole: current.decidedByRole,
              approvedBy: current.approvedBy,
              approvedAt: current.approvedAt,
              rejectedBy: current.rejectedBy,
              rejectedAt: current.rejectedAt,
              rejectionReason: current.rejectionReason,
            };

            const nextFields =
              decision === 'APPROVED'
                ? {
                    status: 'APPROVED' as const,
                    isActiveOverlap: true,
                    decidedByRole: actor.globalRole as 'ADMIN' | 'HR_MANAGER' | 'MANAGER',
                    approvedBy: actor._id,
                    approvedAt: now,
                  }
                : {
                    status: 'REJECTED' as const,
                    isActiveOverlap: false,
                    decidedByRole: actor.globalRole as 'ADMIN' | 'HR_MANAGER' | 'MANAGER',
                    rejectedBy: actor._id,
                    rejectedAt: now,
                    rejectionReason,
                  };

            const saved = await LeaveRequest.findOneAndUpdate(
              { _id: current._id, status: 'PENDING' },
              { $set: nextFields },
              { returnDocument: 'after', ...sessionOpts }
            );

            if (!saved) {
              throw new AppError(
                'Leave request was concurrently modified. Please refresh.',
                409,
                'INVALID_STATE_TRANSITION'
              );
            }
            updated = true;

            const [auditDoc] = await HrAuditLog.create(
              [
                {
                  actorId: actor._id,
                  targetUserId: current.employeeId,
                  action:
                    decision === 'APPROVED'
                      ? 'LEAVE_REQUEST_APPROVED'
                      : 'LEAVE_REQUEST_REJECTED',
                  entityType: 'LEAVE_REQUEST',
                  entityId: current._id,
                  metadata: {
                    previousStatus: 'PENDING',
                    newStatus: decision,
                    leaveType: current.leaveType,
                    startDate: current.startDate,
                    endDate: current.endDate,
                    totalLeaveDays: current.totalLeaveDays,
                    ...(rejectionReason ? { reason: rejectionReason } : {}),
                  },
                },
              ],
              sessionOpts
            );
            createdAuditId = auditDoc._id;

            return saved;
          });
        } catch (txError) {
          const supportsTx = await checkTransactionSupport();
          if (!supportsTx) {
            if (createdAuditId) {
              await HrAuditLog.deleteOne({ _id: createdAuditId }).catch(() => {});
            }
            if (updated && prevSnapshot) {
              await LeaveRequest.updateOne({ _id: leaveId }, { $set: prevSnapshot }).catch(() => {});
            }
          }
          throw txError;
        }
      }
    );

    await updatedDoc.populate(LEAVE_POPULATE_FIELDS);
    const [leaveRequest] = await serializeLeaveList([updatedDoc]);

    res.status(200).json({
      success: true,
      data: { leaveRequest },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/leave/:id/approve
 */
export const approveLeaveRequest = (req: Request, res: Response, next: NextFunction): Promise<void> =>
  decidePendingLeave(req, res, next, 'APPROVED');

/**
 * POST /api/v1/leave/:id/reject
 */
export const rejectLeaveRequest = (req: Request, res: Response, next: NextFunction): Promise<void> =>
  decidePendingLeave(req, res, next, 'REJECTED');

/**
 * POST /api/v1/leave/:id/override
 * Explicit HR_MANAGER / ADMIN override of a prior APPROVED or REJECTED decision.
 */
export const overrideLeaveDecision = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const actor = req.user!;
    const leaveId = parseObjectIdOrThrow(req.params.id, 'leave request identifier');
    const validated = overrideLeaveSchema.parse(req.body);

    const peeked = await LeaveRequest.findById(leaveId).select('employeeId');
    if (!peeked) {
      throw new AppError('Leave request not found', 404, 'LEAVE_NOT_FOUND');
    }

    const updatedDoc = await withManagerLock(
      [`leave:${peeked.employeeId.toString()}`, `leave-req:${leaveId.toString()}`],
      async () => {
        let updated = false;
        let prevSnapshot: Record<string, unknown> | null = null;
        let createdAuditId: Types.ObjectId | null = null;

        try {
          return await withTransaction(async (session) => {
            updated = false;
            prevSnapshot = null;
            createdAuditId = null;
            const sessionOpts = session ? { session } : {};

            const current = await LeaveRequest.findById(leaveId).session(session ?? null);
            if (!current) {
              throw new AppError('Leave request not found', 404, 'LEAVE_NOT_FOUND');
            }

            if (current.employeeId.equals(actor._id)) {
              throw new AppError(
                'You cannot override a decision on your own leave request',
                403,
                'SELF_APPROVAL_FORBIDDEN'
              );
            }

            if (actor.globalRole === 'HR_MANAGER') {
              if (current.applicantRole === 'HR_MANAGER') {
                throw new AppError(
                  'Only Administrators can override HR Manager leave decisions',
                  403,
                  'FORBIDDEN'
                );
              }
              if (current.decidedByRole !== 'MANAGER') {
                throw new AppError(
                  'HR Managers can only override decisions made by Reporting Managers',
                  403,
                  'FORBIDDEN'
                );
              }
            }

            if (current.status !== 'APPROVED' && current.status !== 'REJECTED') {
              throw new AppError(
                `Only previously APPROVED or REJECTED requests can be overridden (current status: ${current.status})`,
                409,
                'INVALID_STATE_TRANSITION'
              );
            }

            if (current.status === validated.decision) {
              throw new AppError(
                `Leave request already has status ${validated.decision}`,
                409,
                'INVALID_STATE_TRANSITION'
              );
            }

            if (validated.decision === 'APPROVED') {
              const overlap = await LeaveRequest.findOne({
                _id: { $ne: current._id },
                employeeId: current.employeeId,
                status: { $in: ['PENDING', 'APPROVED'] },
                startDate: { $lte: current.endDate },
                endDate: { $gte: current.startDate },
              }).session(session ?? null);

              if (overlap) {
                throw new AppError(
                  `Cannot override to APPROVED because employee already has an overlapping ${overlap.status} request`,
                  409,
                  'OVERLAPPING_LEAVE_REQUEST'
                );
              }
            }

            const now = new Date();
            const prevDecider =
              current.status === 'APPROVED' ? current.approvedBy : current.rejectedBy;
            const prevDecidedAt =
              current.status === 'APPROVED' ? current.approvedAt : current.rejectedAt;
            const prevReason = current.status === 'REJECTED' ? current.rejectionReason : null;

            const recordedPrevious = {
              status: current.status,
              decidedBy: prevDecider ?? actor._id,
              decidedByRole: (current.decidedByRole ?? 'MANAGER') as 'ADMIN' | 'HR_MANAGER' | 'MANAGER',
              decidedAt: prevDecidedAt ?? current.updatedAt,
              reason: prevReason ?? null,
            };

            prevSnapshot = {
              status: current.status,
              isActiveOverlap: current.isActiveOverlap,
              decidedByRole: current.decidedByRole,
              approvedBy: current.approvedBy,
              approvedAt: current.approvedAt,
              rejectedBy: current.rejectedBy,
              rejectedAt: current.rejectedAt,
              rejectionReason: current.rejectionReason,
              overriddenBy: current.overriddenBy,
              overriddenAt: current.overriddenAt,
              overrideReason: current.overrideReason,
              previousDecision: current.previousDecision,
            };

            const setFields =
              validated.decision === 'APPROVED'
                ? {
                    status: 'APPROVED' as const,
                    isActiveOverlap: true,
                    decidedByRole: actor.globalRole as 'ADMIN' | 'HR_MANAGER',
                    approvedBy: actor._id,
                    approvedAt: now,
                    overriddenBy: actor._id,
                    overriddenAt: now,
                    overrideReason: validated.overrideReason,
                    previousDecision: recordedPrevious,
                  }
                : {
                    status: 'REJECTED' as const,
                    isActiveOverlap: false,
                    decidedByRole: actor.globalRole as 'ADMIN' | 'HR_MANAGER',
                    rejectedBy: actor._id,
                    rejectedAt: now,
                    rejectionReason: validated.overrideReason,
                    overriddenBy: actor._id,
                    overriddenAt: now,
                    overrideReason: validated.overrideReason,
                    previousDecision: recordedPrevious,
                  };

            let saved: ILeaveRequestDocument | null = null;
            try {
              saved = await LeaveRequest.findOneAndUpdate(
                { _id: current._id, status: current.status },
                { $set: setFields },
                { returnDocument: 'after', ...sessionOpts }
              );
            } catch (err: unknown) {
              const mongoErr = err as { code?: number };
              if (mongoErr?.code === 11000) {
                throw new AppError(
                  'Cannot override to APPROVED due to overlapping leave dates',
                  409,
                  'OVERLAPPING_LEAVE_REQUEST'
                );
              }
              throw err;
            }

            if (!saved) {
              throw new AppError(
                'Leave request was concurrently modified. Please refresh.',
                409,
                'INVALID_STATE_TRANSITION'
              );
            }
            updated = true;

            const [auditDoc] = await HrAuditLog.create(
              [
                {
                  actorId: actor._id,
                  targetUserId: current.employeeId,
                  action: 'LEAVE_DECISION_OVERRIDDEN',
                  entityType: 'LEAVE_REQUEST',
                  entityId: current._id,
                  metadata: {
                    previousStatus: current.status,
                    newStatus: validated.decision,
                    previousDecision: {
                      status: recordedPrevious.status,
                      decidedBy: recordedPrevious.decidedBy.toString(),
                      decidedByRole: recordedPrevious.decidedByRole,
                      decidedAt: recordedPrevious.decidedAt.toISOString(),
                      reason: recordedPrevious.reason,
                    },
                    overrideReason: validated.overrideReason,
                    leaveType: current.leaveType,
                    startDate: current.startDate,
                    endDate: current.endDate,
                  },
                },
              ],
              sessionOpts
            );
            createdAuditId = auditDoc._id;

            return saved;
          });
        } catch (txError) {
          const supportsTx = await checkTransactionSupport();
          if (!supportsTx) {
            if (createdAuditId) {
              await HrAuditLog.deleteOne({ _id: createdAuditId }).catch(() => {});
            }
            if (updated && prevSnapshot) {
              await LeaveRequest.updateOne({ _id: leaveId }, { $set: prevSnapshot }).catch(() => {});
            }
          }
          throw txError;
        }
      }
    );

    await updatedDoc.populate(LEAVE_POPULATE_FIELDS);
    const [leaveRequest] = await serializeLeaveList([updatedDoc]);

    res.status(200).json({
      success: true,
      data: { leaveRequest },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/leave/:id/withdraw
 * Only the applicant may withdraw their own PENDING leave request.
 */
export const withdrawLeaveRequest = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const actor = req.user!;
    withdrawLeaveSchema.parse(req.body ?? {});
    const leaveId = parseObjectIdOrThrow(req.params.id, 'leave request identifier');

    const peeked = await LeaveRequest.findById(leaveId).select('employeeId');
    if (!peeked || !peeked.employeeId.equals(actor._id)) {
      throw new AppError(
        'Only the applicant may withdraw their own pending leave request',
        403,
        'FORBIDDEN'
      );
    }

    const updatedDoc = await withManagerLock(
      [`leave:${actor._id.toString()}`, `leave-req:${leaveId.toString()}`],
      async () => {
        let updated = false;
        let prevSnapshot: Record<string, unknown> | null = null;
        let createdAuditId: Types.ObjectId | null = null;

        try {
          return await withTransaction(async (session) => {
            updated = false;
            prevSnapshot = null;
            createdAuditId = null;
            const sessionOpts = session ? { session } : {};

            const current = await LeaveRequest.findById(leaveId).session(session ?? null);
            if (!current || !current.employeeId.equals(actor._id)) {
              throw new AppError(
                'Only the applicant may withdraw their own pending leave request',
                403,
                'FORBIDDEN'
              );
            }

            if (current.status !== 'PENDING') {
              throw new AppError(
                `Cannot withdraw leave request with status ${current.status}`,
                409,
                'INVALID_STATE_TRANSITION'
              );
            }

            prevSnapshot = {
              status: current.status,
              isActiveOverlap: current.isActiveOverlap,
              withdrawnAt: current.withdrawnAt,
            };

            const now = new Date();
            const saved = await LeaveRequest.findOneAndUpdate(
              { _id: current._id, employeeId: actor._id, status: 'PENDING' },
              {
                $set: {
                  status: 'WITHDRAWN',
                  isActiveOverlap: false,
                  withdrawnAt: now,
                },
              },
              { returnDocument: 'after', ...sessionOpts }
            );

            if (!saved) {
              throw new AppError(
                'Leave request could not be withdrawn due to concurrent update',
                409,
                'INVALID_STATE_TRANSITION'
              );
            }
            updated = true;

            const [auditDoc] = await HrAuditLog.create(
              [
                {
                  actorId: actor._id,
                  targetUserId: actor._id,
                  action: 'LEAVE_REQUEST_WITHDRAWN',
                  entityType: 'LEAVE_REQUEST',
                  entityId: current._id,
                  metadata: {
                    previousStatus: 'PENDING',
                    newStatus: 'WITHDRAWN',
                    leaveType: current.leaveType,
                    startDate: current.startDate,
                    endDate: current.endDate,
                    totalLeaveDays: current.totalLeaveDays,
                  },
                },
              ],
              sessionOpts
            );
            createdAuditId = auditDoc._id;

            return saved;
          });
        } catch (txError) {
          const supportsTx = await checkTransactionSupport();
          if (!supportsTx) {
            if (createdAuditId) {
              await HrAuditLog.deleteOne({ _id: createdAuditId }).catch(() => {});
            }
            if (updated && prevSnapshot) {
              await LeaveRequest.updateOne({ _id: leaveId }, { $set: prevSnapshot }).catch(() => {});
            }
          }
          throw txError;
        }
      }
    );

    await updatedDoc.populate(LEAVE_POPULATE_FIELDS);
    const [leaveRequest] = await serializeLeaveList([updatedDoc]);

    res.status(200).json({
      success: true,
      data: { leaveRequest },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/leave/:id/cancel
 * Only HR_MANAGER (for non-HR employees/managers) or ADMIN may cancel an APPROVED leave request.
 */
export const cancelLeaveRequest = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const actor = req.user!;
    const leaveId = parseObjectIdOrThrow(req.params.id, 'leave request identifier');
    const validated = cancelLeaveSchema.parse(req.body);

    const peeked = await LeaveRequest.findById(leaveId).select('employeeId');
    if (!peeked) {
      throw new AppError('Leave request not found', 404, 'LEAVE_NOT_FOUND');
    }

    const updatedDoc = await withManagerLock(
      [`leave:${peeked.employeeId.toString()}`, `leave-req:${leaveId.toString()}`],
      async () => {
        let updated = false;
        let prevSnapshot: Record<string, unknown> | null = null;
        let createdAuditId: Types.ObjectId | null = null;

        try {
          return await withTransaction(async (session) => {
            updated = false;
            prevSnapshot = null;
            createdAuditId = null;
            const sessionOpts = session ? { session } : {};

            const current = await LeaveRequest.findById(leaveId).session(session ?? null);
            if (!current) {
              throw new AppError('Leave request not found', 404, 'LEAVE_NOT_FOUND');
            }

            if (actor.globalRole === 'HR_MANAGER' && current.applicantRole === 'HR_MANAGER') {
              throw new AppError(
                'Only Administrators can cancel HR Manager approved leave requests',
                403,
                'FORBIDDEN'
              );
            }

            if (current.status !== 'APPROVED') {
              throw new AppError(
                `Only APPROVED leave requests can be cancelled (current status: ${current.status})`,
                409,
                'INVALID_STATE_TRANSITION'
              );
            }

            prevSnapshot = {
              status: current.status,
              isActiveOverlap: current.isActiveOverlap,
              cancelledBy: current.cancelledBy,
              cancelledAt: current.cancelledAt,
              cancellationReason: current.cancellationReason,
            };

            const now = new Date();
            const saved = await LeaveRequest.findOneAndUpdate(
              { _id: current._id, status: 'APPROVED' },
              {
                $set: {
                  status: 'CANCELLED',
                  isActiveOverlap: false,
                  cancelledBy: actor._id,
                  cancelledAt: now,
                  cancellationReason: validated.cancellationReason,
                },
              },
              { returnDocument: 'after', ...sessionOpts }
            );

            if (!saved) {
              throw new AppError(
                'Leave request was concurrently modified. Please refresh.',
                409,
                'INVALID_STATE_TRANSITION'
              );
            }
            updated = true;

            const [auditDoc] = await HrAuditLog.create(
              [
                {
                  actorId: actor._id,
                  targetUserId: current.employeeId,
                  action: 'LEAVE_APPROVED_CANCELLED',
                  entityType: 'LEAVE_REQUEST',
                  entityId: current._id,
                  metadata: {
                    previousStatus: 'APPROVED',
                    newStatus: 'CANCELLED',
                    cancellationReason: validated.cancellationReason,
                    leaveType: current.leaveType,
                    startDate: current.startDate,
                    endDate: current.endDate,
                    totalLeaveDays: current.totalLeaveDays,
                  },
                },
              ],
              sessionOpts
            );
            createdAuditId = auditDoc._id;

            return saved;
          });
        } catch (txError) {
          const supportsTx = await checkTransactionSupport();
          if (!supportsTx) {
            if (createdAuditId) {
              await HrAuditLog.deleteOne({ _id: createdAuditId }).catch(() => {});
            }
            if (updated && prevSnapshot) {
              await LeaveRequest.updateOne({ _id: leaveId }, { $set: prevSnapshot }).catch(() => {});
            }
          }
          throw txError;
        }
      }
    );

    await updatedDoc.populate(LEAVE_POPULATE_FIELDS);
    const [leaveRequest] = await serializeLeaveList([updatedDoc]);

    res.status(200).json({
      success: true,
      data: { leaveRequest },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};
