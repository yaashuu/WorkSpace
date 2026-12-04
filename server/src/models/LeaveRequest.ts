import { Schema, model, Model, Types, HydratedDocument } from 'mongoose';
import { DEFAULT_ATTENDANCE_TIMEZONE } from '../utils/attendanceTime';

export const LEAVE_TYPES = ['CASUAL_LEAVE', 'SICK_LEAVE', 'UNPAID_LEAVE'] as const;
export type LeaveType = (typeof LEAVE_TYPES)[number];

export const LEAVE_DURATION_TYPES = ['FULL_DAY', 'HALF_DAY'] as const;
export type LeaveDurationType = (typeof LEAVE_DURATION_TYPES)[number];

export const LEAVE_STATUSES = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
  'WITHDRAWN',
] as const;
export type LeaveStatus = (typeof LEAVE_STATUSES)[number];

export const LEAVE_APPROVER_ROLES = ['MANAGER', 'HR_MANAGER', 'ADMIN'] as const;
export type LeaveApproverRole = (typeof LEAVE_APPROVER_ROLES)[number];

export interface ILeavePreviousDecision {
  status: 'APPROVED' | 'REJECTED';
  decidedBy: Types.ObjectId;
  decidedByRole: LeaveApproverRole;
  decidedAt: Date;
  reason: string | null;
}

export interface ILeaveScheduleSnapshot {
  timezone: string;
  workingDays: number[];
}

export interface ILeaveRequest {
  _id: Types.ObjectId;
  employeeId: Types.ObjectId;
  applicantRole: 'EMPLOYEE' | 'MANAGER' | 'HR_MANAGER';
  leaveType: LeaveType;
  startDate: string;
  endDate: string;
  durationType: LeaveDurationType;
  totalLeaveDays: number;
  eligibleDates: string[];
  scheduleSnapshot: ILeaveScheduleSnapshot;
  reason: string;
  status: LeaveStatus;
  isActiveOverlap: boolean;
  assignedApproverId: Types.ObjectId | null;
  assignedApproverRole: LeaveApproverRole;
  decidedByRole: LeaveApproverRole | null;
  approvedBy: Types.ObjectId | null;
  approvedAt: Date | null;
  rejectedBy: Types.ObjectId | null;
  rejectedAt: Date | null;
  rejectionReason: string | null;
  overriddenBy: Types.ObjectId | null;
  overriddenAt: Date | null;
  overrideReason: string | null;
  previousDecision: ILeavePreviousDecision | null;
  cancelledBy: Types.ObjectId | null;
  cancelledAt: Date | null;
  cancellationReason: string | null;
  withdrawnAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LeaveUserSummary {
  _id: string;
  fullName: string;
  email: string;
  avatarUrl: string | null;
  globalRole: string;
  isActive: boolean;
  employeeCode?: string | null;
}

export interface LeaveRequestResponse {
  _id: string;
  employeeId: string;
  employee?: LeaveUserSummary | null;
  applicantRole: 'EMPLOYEE' | 'MANAGER' | 'HR_MANAGER';
  leaveType: LeaveType;
  startDate: string;
  endDate: string;
  durationType: LeaveDurationType;
  totalLeaveDays: number;
  eligibleDates: string[];
  scheduleSnapshot: ILeaveScheduleSnapshot;
  reason: string;
  status: LeaveStatus;
  assignedApproverId: string | null;
  assignedApprover?: LeaveUserSummary | null;
  assignedApproverRole: LeaveApproverRole;
  decidedByRole: LeaveApproverRole | null;
  approvedBy: string | null;
  approver?: LeaveUserSummary | null;
  approvedAt: string | null;
  rejectedBy: string | null;
  rejector?: LeaveUserSummary | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  overriddenBy: string | null;
  overrider?: LeaveUserSummary | null;
  overriddenAt: string | null;
  overrideReason: string | null;
  previousDecision: {
    status: 'APPROVED' | 'REJECTED';
    decidedBy: string;
    decidedByRole: LeaveApproverRole;
    decidedAt: string;
    reason: string | null;
  } | null;
  cancelledBy: string | null;
  canceller?: LeaveUserSummary | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  withdrawnAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const isPopulatedUser = (u: any): u is Record<string, any> =>
  Boolean(u && typeof u === 'object' && u._id && u.fullName && u.email);

const extractUserId = (u: any): string | null => {
  if (!u) return null;
  if (isPopulatedUser(u)) return u._id.toString();
  return u.toString();
};

const toUserSummary = (
  u: any,
  employeeCodeByUserId?: Map<string, string>
): LeaveUserSummary | null => {
  if (!isPopulatedUser(u)) return null;
  const idStr = u._id.toString();
  return {
    _id: idStr,
    fullName: u.fullName,
    email: u.email,
    avatarUrl: u.avatarUrl ?? null,
    globalRole: u.globalRole,
    isActive: Boolean(u.isActive),
    employeeCode: employeeCodeByUserId?.get(idStr) ?? null,
  };
};

const toIsoOrNull = (val: unknown): string | null => {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : String(val);
};

export const toLeaveRequestResponse = (
  doc: any,
  employeeCodeByUserId?: Map<string, string>
): LeaveRequestResponse => {
  const empIdStr = extractUserId(doc.employeeId)!;

  return {
    _id: doc._id.toString(),
    employeeId: empIdStr,
    employee: toUserSummary(doc.employeeId, employeeCodeByUserId),
    applicantRole: doc.applicantRole,
    leaveType: doc.leaveType,
    startDate: doc.startDate,
    endDate: doc.endDate,
    durationType: doc.durationType,
    totalLeaveDays: Number(doc.totalLeaveDays ?? 0),
    eligibleDates: Array.isArray(doc.eligibleDates) ? [...doc.eligibleDates] : [],
    scheduleSnapshot: doc.scheduleSnapshot ?? {
      timezone: DEFAULT_ATTENDANCE_TIMEZONE,
      workingDays: [1, 2, 3, 4, 5],
    },
    reason: doc.reason,
    status: doc.status,
    assignedApproverId: extractUserId(doc.assignedApproverId),
    assignedApprover: toUserSummary(doc.assignedApproverId, employeeCodeByUserId),
    assignedApproverRole: doc.assignedApproverRole,
    decidedByRole: doc.decidedByRole ?? null,
    approvedBy: extractUserId(doc.approvedBy),
    approver: toUserSummary(doc.approvedBy, employeeCodeByUserId),
    approvedAt: toIsoOrNull(doc.approvedAt),
    rejectedBy: extractUserId(doc.rejectedBy),
    rejector: toUserSummary(doc.rejectedBy, employeeCodeByUserId),
    rejectedAt: toIsoOrNull(doc.rejectedAt),
    rejectionReason: doc.rejectionReason ?? null,
    overriddenBy: extractUserId(doc.overriddenBy),
    overrider: toUserSummary(doc.overriddenBy, employeeCodeByUserId),
    overriddenAt: toIsoOrNull(doc.overriddenAt),
    overrideReason: doc.overrideReason ?? null,
    previousDecision: doc.previousDecision
      ? {
          status: doc.previousDecision.status,
          decidedBy: extractUserId(doc.previousDecision.decidedBy)!,
          decidedByRole: doc.previousDecision.decidedByRole,
          decidedAt: toIsoOrNull(doc.previousDecision.decidedAt)!,
          reason: doc.previousDecision.reason ?? null,
        }
      : null,
    cancelledBy: extractUserId(doc.cancelledBy),
    canceller: toUserSummary(doc.cancelledBy, employeeCodeByUserId),
    cancelledAt: toIsoOrNull(doc.cancelledAt),
    cancellationReason: doc.cancellationReason ?? null,
    withdrawnAt: toIsoOrNull(doc.withdrawnAt),
    createdAt: toIsoOrNull(doc.createdAt)!,
    updatedAt: toIsoOrNull(doc.updatedAt)!,
  };
};

const leavePreviousDecisionSchema = new Schema<ILeavePreviousDecision>(
  {
    status: { type: String, enum: ['APPROVED', 'REJECTED'], required: true },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    decidedByRole: { type: String, enum: LEAVE_APPROVER_ROLES, required: true },
    decidedAt: { type: Date, required: true },
    reason: { type: String, default: null, maxlength: 500 },
  },
  { _id: false }
);

const leaveScheduleSnapshotSchema = new Schema<ILeaveScheduleSnapshot>(
  {
    timezone: { type: String, required: true, default: DEFAULT_ATTENDANCE_TIMEZONE },
    workingDays: { type: [Number], required: true, default: [1, 2, 3, 4, 5] },
  },
  { _id: false }
);

const leaveRequestSchema = new Schema<ILeaveRequest>(
  {
    employeeId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    applicantRole: {
      type: String,
      enum: ['EMPLOYEE', 'MANAGER', 'HR_MANAGER'],
      required: true,
    },
    leaveType: {
      type: String,
      enum: LEAVE_TYPES,
      required: true,
    },
    startDate: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    endDate: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    durationType: {
      type: String,
      enum: LEAVE_DURATION_TYPES,
      required: true,
    },
    totalLeaveDays: {
      type: Number,
      required: true,
      min: 0.5,
    },
    eligibleDates: {
      type: [String],
      required: true,
      validate: {
        validator: (dates: string[]) => Array.isArray(dates) && dates.length >= 1,
        message: 'Leave request must include at least one eligible working date',
      },
    },
    scheduleSnapshot: {
      type: leaveScheduleSnapshotSchema,
      required: true,
    },
    reason: {
      type: String,
      required: true,
      trim: true,
      minlength: 5,
      maxlength: 500,
    },
    status: {
      type: String,
      enum: LEAVE_STATUSES,
      default: 'PENDING',
    },
    isActiveOverlap: {
      type: Boolean,
      default: true,
    },
    assignedApproverId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    assignedApproverRole: {
      type: String,
      enum: LEAVE_APPROVER_ROLES,
      required: true,
    },
    decidedByRole: {
      type: String,
      enum: LEAVE_APPROVER_ROLES,
      default: null,
    },
    approvedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    approvedAt: {
      type: Date,
      default: null,
    },
    rejectedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    rejectedAt: {
      type: Date,
      default: null,
    },
    rejectionReason: {
      type: String,
      default: null,
      maxlength: 500,
    },
    overriddenBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    overriddenAt: {
      type: Date,
      default: null,
    },
    overrideReason: {
      type: String,
      default: null,
      maxlength: 500,
    },
    previousDecision: {
      type: leavePreviousDecisionSchema,
      default: null,
    },
    cancelledBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancellationReason: {
      type: String,
      default: null,
      maxlength: 500,
    },
    withdrawnAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (_doc, ret) => {
        delete (ret as Record<string, unknown>).isActiveOverlap;
        delete (ret as Record<string, unknown>).__v;
        return ret;
      },
    },
  }
);

// Atomic DB-level prevention of overlapping PENDING or APPROVED working days per employee
leaveRequestSchema.index(
  { employeeId: 1, eligibleDates: 1 },
  {
    unique: true,
    partialFilterExpression: { isActiveOverlap: true },
  }
);
leaveRequestSchema.index({ employeeId: 1, status: 1, startDate: 1, endDate: 1 });
leaveRequestSchema.index({ assignedApproverId: 1, status: 1, createdAt: -1 });
leaveRequestSchema.index({ status: 1, eligibleDates: 1 });
leaveRequestSchema.index({ employeeId: 1, createdAt: -1 });

export type ILeaveRequestDocument = HydratedDocument<ILeaveRequest>;
export type LeaveRequestModel = Model<ILeaveRequest>;
export const LeaveRequest = model<ILeaveRequest, LeaveRequestModel>(
  'LeaveRequest',
  leaveRequestSchema
);
