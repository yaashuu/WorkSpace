import { ClientSession, Types } from 'mongoose';
import { AppError } from '../errors/AppError';
import { CompanyHoliday } from '../models/CompanyHoliday';
import { EmployeeProfile, IEmployeeProfileDocument } from '../models/EmployeeProfile';
import { HrAuditLog } from '../models/HrAuditLog';
import {
  ILeaveRequestDocument,
  LeaveApproverRole,
  LeaveDurationType,
  LeaveRequest,
  LeaveRequestResponse,
  toLeaveRequestResponse,
} from '../models/LeaveRequest';
import { IUserDocument, User } from '../models/User';
import {
  enumerateDateStrings,
  getLocalDateString,
  getLocalDayOfWeek,
} from '../utils/attendanceTime';
import { getOrCreateAttendanceSettings } from './attendanceService';

const MAX_LEAVE_RANGE_DAYS = 366;

export const LEAVE_POPULATE_FIELDS = [
  { path: 'employeeId', select: 'fullName email avatarUrl globalRole isActive' },
  { path: 'assignedApproverId', select: 'fullName email avatarUrl globalRole isActive' },
  { path: 'approvedBy', select: 'fullName email avatarUrl globalRole isActive' },
  { path: 'rejectedBy', select: 'fullName email avatarUrl globalRole isActive' },
  { path: 'overriddenBy', select: 'fullName email avatarUrl globalRole isActive' },
  { path: 'cancelledBy', select: 'fullName email avatarUrl globalRole isActive' },
  { path: 'previousDecision.decidedBy', select: 'fullName email avatarUrl globalRole isActive' },
];

export interface LeaveDurationCalculation {
  eligibleDates: string[];
  totalLeaveDays: number;
  scheduleSnapshot: {
    timezone: string;
    workingDays: number[];
  };
}

/**
 * Validates calendar/date rules and calculates authoritative server-side leave duration
 * excluding configured weekly offs and CompanyHoliday dates.
 */
export const calculateLeaveDuration = async (
  startDate: string,
  endDate: string,
  durationType: LeaveDurationType
): Promise<LeaveDurationCalculation> => {
  const settings = await getOrCreateAttendanceSettings();
  const todayStr = getLocalDateString(new Date(), settings.timezone);

  if (startDate < todayStr) {
    throw new AppError(
      `Leave cannot be requested for past dates (earliest allowed date is ${todayStr} in ${settings.timezone})`,
      400,
      'PAST_DATE_NOT_ALLOWED'
    );
  }

  if (startDate > endDate) {
    throw new AppError('startDate cannot be later than endDate', 400, 'INVALID_DATE_RANGE');
  }

  const allDates = enumerateDateStrings(startDate, endDate);
  if (allDates.length > MAX_LEAVE_RANGE_DAYS) {
    throw new AppError(
      `Leave request range cannot exceed ${MAX_LEAVE_RANGE_DAYS} calendar days`,
      400,
      'LEAVE_SPAN_TOO_LARGE'
    );
  }

  const holidays = await CompanyHoliday.find({
    date: { $gte: startDate, $lte: endDate },
  })
    .select('date')
    .lean();
  const holidaySet = new Set(holidays.map((h) => h.date));

  const eligibleDates = allDates.filter(
    (dateStr) =>
      settings.workingDays.includes(getLocalDayOfWeek(dateStr)) && !holidaySet.has(dateStr)
  );

  if (eligibleDates.length === 0) {
    throw new AppError(
      'Selected leave dates contain no eligible working days (only weekly offs or company holidays)',
      400,
      'NO_ELIGIBLE_WORKING_DAYS'
    );
  }

  if (durationType === 'HALF_DAY') {
    if (startDate !== endDate || eligibleDates.length !== 1) {
      throw new AppError(
        'Half-day leave requests must cover exactly one eligible working day',
        400,
        'INVALID_HALF_DAY_REQUEST'
      );
    }
  }

  const totalLeaveDays = durationType === 'HALF_DAY' ? 0.5 : eligibleDates.length;

  return {
    eligibleDates,
    totalLeaveDays,
    scheduleSnapshot: {
      timezone: settings.timezone,
      workingDays: [...settings.workingDays].sort((a, b) => a - b),
    },
  };
};

export interface ResolvedApproverResult {
  assignedApproverId: Types.ObjectId | null;
  assignedApproverRole: LeaveApproverRole;
  reassignedFromInactiveManager: boolean;
}

/**
 * Resolves the authoritative leave approver strictly from role + EmployeeProfile.reportingManagerId.
 * Project membership or Primary PM status is never considered.
 */
export const resolveLeaveApprover = async (
  applicant: Pick<IUserDocument, '_id' | 'globalRole'>,
  profile: Pick<IEmployeeProfileDocument, 'reportingManagerId'> | null,
  session?: ClientSession | null
): Promise<ResolvedApproverResult> => {
  if (applicant.globalRole === 'ADMIN') {
    throw new AppError(
      'Administrator accounts cannot apply for or maintain leave requests',
      403,
      'ADMIN_LEAVE_NOT_SUPPORTED'
    );
  }

  if (applicant.globalRole === 'HR_MANAGER') {
    return {
      assignedApproverId: null,
      assignedApproverRole: 'ADMIN',
      reassignedFromInactiveManager: false,
    };
  }

  // EMPLOYEE or MANAGER: route to active Reporting Manager, or fallback to HR_MANAGER
  if (!profile?.reportingManagerId) {
    return {
      assignedApproverId: null,
      assignedApproverRole: 'HR_MANAGER',
      reassignedFromInactiveManager: false,
    };
  }

  const manager = await User.findById(profile.reportingManagerId)
    .select('_id globalRole isActive')
    .session(session ?? null)
    .lean();

  if (
    manager &&
    manager.isActive &&
    manager.globalRole === 'MANAGER' &&
    !manager._id.equals(applicant._id)
  ) {
    return {
      assignedApproverId: manager._id,
      assignedApproverRole: 'MANAGER',
      reassignedFromInactiveManager: false,
    };
  }

  // Reporting Manager is inactive, demoted, or missing -> safely fallback to HR_MANAGER
  return {
    assignedApproverId: null,
    assignedApproverRole: 'HR_MANAGER',
    reassignedFromInactiveManager: true,
  };
};

/**
 * Re-routes a PENDING request whose assigned Reporting Manager has since become inactive or demoted,
 * logging the transition in HrAuditLog without modifying EmployeeProfile.reportingManagerId.
 */
export const syncInactivePendingApprover = async (
  leaveDoc: ILeaveRequestDocument,
  actorId: Types.ObjectId,
  session?: ClientSession | null
): Promise<ILeaveRequestDocument> => {
  if (leaveDoc.status !== 'PENDING' || leaveDoc.assignedApproverRole !== 'MANAGER') {
    return leaveDoc;
  }

  const [mgr, profile] = await Promise.all([
    leaveDoc.assignedApproverId
      ? User.findById(leaveDoc.assignedApproverId)
          .select('_id globalRole isActive')
          .session(session ?? null)
          .lean()
      : null,
    EmployeeProfile.findOne({ userId: leaveDoc.employeeId })
      .select('reportingManagerId')
      .session(session ?? null)
      .lean(),
  ]);

  const currentProfileMgrId = profile?.reportingManagerId?.toString() ?? null;
  const assignedIdStr = leaveDoc.assignedApproverId?.toString() ?? null;

  if (
    mgr &&
    mgr.isActive &&
    mgr.globalRole === 'MANAGER' &&
    assignedIdStr &&
    currentProfileMgrId === assignedIdStr
  ) {
    return leaveDoc;
  }

  const resolved = await resolveLeaveApprover(
    { _id: leaveDoc.employeeId, globalRole: leaveDoc.applicantRole },
    profile,
    session
  );

  const prevApproverId = leaveDoc.assignedApproverId?.toString() ?? null;
  const sessionOpts = session ? { session } : {};

  const updated = await LeaveRequest.findOneAndUpdate(
    {
      _id: leaveDoc._id,
      status: 'PENDING',
      assignedApproverRole: 'MANAGER',
    },
    {
      $set: {
        assignedApproverId: resolved.assignedApproverId,
        assignedApproverRole: resolved.assignedApproverRole,
      },
    },
    { returnDocument: 'after', ...sessionOpts }
  );

  if (updated) {
    await HrAuditLog.create(
      [
        {
          actorId,
          targetUserId: leaveDoc.employeeId,
          action: 'LEAVE_APPROVER_REASSIGNED',
          entityType: 'LEAVE_REQUEST',
          entityId: leaveDoc._id,
          metadata: {
            previousApproverId: prevApproverId,
            previousApproverRole: 'MANAGER',
            newApproverId: resolved.assignedApproverId?.toString() ?? null,
            newApproverRole: resolved.assignedApproverRole,
            reason:
              !mgr || !mgr.isActive || mgr.globalRole !== 'MANAGER'
                ? 'Assigned reporting manager is inactive or no longer eligible'
                : 'Applicant reporting manager changed',
          },
        },
      ],
      sessionOpts
    );
    return updated;
  }

  return leaveDoc;
};

/**
 * Scans pending Manager-assigned requests to re-route any whose Reporting Manager became inactive/demoted/changed.
 */
export const reconcileInactivePendingApprovers = async (
  actorId: Types.ObjectId
): Promise<void> => {
  const pendingManagerReqs = await LeaveRequest.find({
    status: 'PENDING',
    assignedApproverRole: 'MANAGER',
  });
  if (pendingManagerReqs.length === 0) return;

  const mgrIds = Array.from(
    new Set(
      pendingManagerReqs
        .map((r) => r.assignedApproverId)
        .filter((id): id is Types.ObjectId => Boolean(id))
        .map((id) => id.toString())
    )
  ).map((id) => new Types.ObjectId(id));

  const empIds = Array.from(
    new Set(pendingManagerReqs.map((r) => r.employeeId.toString()))
  ).map((id) => new Types.ObjectId(id));

  const [activeManagers, profiles] = await Promise.all([
    User.find({
      _id: { $in: mgrIds },
      isActive: true,
      globalRole: 'MANAGER',
    })
      .select('_id')
      .lean(),
    EmployeeProfile.find({ userId: { $in: empIds } })
      .select('userId reportingManagerId')
      .lean(),
  ]);

  const activeSet = new Set(activeManagers.map((m) => m._id.toString()));
  const profileMgrByEmp = new Map<string, string | null>();
  for (const p of profiles) {
    profileMgrByEmp.set(p.userId.toString(), p.reportingManagerId?.toString() ?? null);
  }

  for (const reqDoc of pendingManagerReqs) {
    const assignedIdStr = reqDoc.assignedApproverId?.toString() ?? null;
    const currentMgrStr = profileMgrByEmp.get(reqDoc.employeeId.toString()) ?? null;
    if (!assignedIdStr || !activeSet.has(assignedIdStr) || currentMgrStr !== assignedIdStr) {
      await syncInactivePendingApprover(reqDoc, actorId);
    }
  }
};

const collectUserIdsFromLeaves = (docs: any[]): Types.ObjectId[] => {
  const ids = new Set<string>();
  const fields = [
    'employeeId',
    'assignedApproverId',
    'approvedBy',
    'rejectedBy',
    'overriddenBy',
    'cancelledBy',
  ];
  for (const doc of docs) {
    for (const f of fields) {
      const val = doc[f];
      if (!val) continue;
      ids.add(typeof val === 'object' && val._id ? val._id.toString() : val.toString());
    }
    if (doc.previousDecision?.decidedBy) {
      const val = doc.previousDecision.decidedBy;
      ids.add(typeof val === 'object' && val._id ? val._id.toString() : val.toString());
    }
  }
  return Array.from(ids).map((id) => new Types.ObjectId(id));
};

export const serializeLeaveList = async (docs: any[]): Promise<LeaveRequestResponse[]> => {
  const userIds = collectUserIdsFromLeaves(docs);
  const profiles =
    userIds.length > 0
      ? await EmployeeProfile.find({ userId: { $in: userIds } })
          .select('userId employeeCode')
          .lean()
      : [];
  const codeMap = new Map<string, string>();
  for (const p of profiles) {
    codeMap.set(p.userId.toString(), p.employeeCode);
  }
  return docs.map((d) => toLeaveRequestResponse(d, codeMap));
};
