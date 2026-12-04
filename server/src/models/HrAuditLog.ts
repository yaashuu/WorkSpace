import { Schema, model, Model, Types } from 'mongoose';

export const HR_AUDIT_ACTIONS = [
  'EMPLOYEE_ACCOUNT_CREATED',
  'EMPLOYEE_PROFILE_UPDATED',
  'SELF_PROFILE_UPDATED',
  'USER_ROLE_CHANGED',
  'REPORTING_MANAGER_ASSIGNED',
  'REPORTING_MANAGER_CHANGED',
  'USER_DEACTIVATED',
  'USER_REACTIVATED',
  'PASSWORD_CHANGED',
  'ATTENDANCE_CHECK_IN',
  'ATTENDANCE_CHECK_OUT',
  'ATTENDANCE_AUTO_ABSENT_MARKED',
  'ATTENDANCE_MANUAL_CREATED',
  'ATTENDANCE_MANUAL_UPDATED',
  'ATTENDANCE_CORRECTION_SUBMITTED',
  'ATTENDANCE_CORRECTION_APPROVED',
  'ATTENDANCE_CORRECTION_REJECTED',
  'ATTENDANCE_SETTINGS_UPDATED',
  'COMPANY_HOLIDAY_CREATED',
  'COMPANY_HOLIDAY_UPDATED',
  'COMPANY_HOLIDAY_DELETED',
  'LEAVE_REQUEST_SUBMITTED',
  'LEAVE_REQUEST_WITHDRAWN',
  'LEAVE_REQUEST_APPROVED',
  'LEAVE_REQUEST_REJECTED',
  'LEAVE_DECISION_OVERRIDDEN',
  'LEAVE_APPROVED_CANCELLED',
  'LEAVE_APPROVER_REASSIGNED',
] as const;
export type HrAuditAction = (typeof HR_AUDIT_ACTIONS)[number];

export const HR_AUDIT_ENTITY_TYPES = [
  'USER',
  'EMPLOYEE_PROFILE',
  'ATTENDANCE',
  'ATTENDANCE_CORRECTION',
  'ATTENDANCE_SETTINGS',
  'COMPANY_HOLIDAY',
  'LEAVE_REQUEST',
] as const;
export type HrAuditEntityType = (typeof HR_AUDIT_ENTITY_TYPES)[number];

export interface IHrAuditLog {
  _id: Types.ObjectId;
  actorId: Types.ObjectId;
  targetUserId: Types.ObjectId;
  action: HrAuditAction;
  entityType: HrAuditEntityType;
  entityId: Types.ObjectId;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export interface HrAuditLogResponse {
  _id: string;
  actorId: string;
  actor?: {
    _id: string;
    fullName: string;
    email: string;
    globalRole: string;
  } | null;
  targetUserId: string;
  targetUser?: {
    _id: string;
    fullName: string;
    email: string;
    globalRole: string;
  } | null;
  action: HrAuditAction;
  entityType: HrAuditEntityType;
  entityId: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

const isPopulatedUser = (u: any): u is Record<string, any> =>
  Boolean(u && typeof u === 'object' && u._id && u.fullName && u.email);

export const toHrAuditLogResponse = (log: any): HrAuditLogResponse => ({
  _id: log._id.toString(),
  actorId: isPopulatedUser(log.actorId) ? log.actorId._id.toString() : log.actorId.toString(),
  actor: isPopulatedUser(log.actorId)
    ? {
        _id: log.actorId._id.toString(),
        fullName: log.actorId.fullName,
        email: log.actorId.email,
        globalRole: log.actorId.globalRole,
      }
    : null,
  targetUserId: isPopulatedUser(log.targetUserId)
    ? log.targetUserId._id.toString()
    : log.targetUserId.toString(),
  targetUser: isPopulatedUser(log.targetUserId)
    ? {
        _id: log.targetUserId._id.toString(),
        fullName: log.targetUserId.fullName,
        email: log.targetUserId.email,
        globalRole: log.targetUserId.globalRole,
      }
    : null,
  action: log.action,
  entityType: log.entityType,
  entityId: log.entityId.toString(),
  metadata: log.metadata ?? {},
  createdAt:
    log.createdAt instanceof Date ? log.createdAt.toISOString() : String(log.createdAt),
});

const hrAuditLogSchema = new Schema<IHrAuditLog>(
  {
    actorId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    targetUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    action: {
      type: String,
      enum: HR_AUDIT_ACTIONS,
      required: true,
    },
    entityType: {
      type: String,
      enum: HR_AUDIT_ENTITY_TYPES,
      required: true,
    },
    entityId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

hrAuditLogSchema.index({ targetUserId: 1, createdAt: -1 });
hrAuditLogSchema.index({ actorId: 1, createdAt: -1 });
hrAuditLogSchema.index({ createdAt: -1 });

export type HrAuditLogModel = Model<IHrAuditLog>;
export const HrAuditLog = model<IHrAuditLog, HrAuditLogModel>('HrAuditLog', hrAuditLogSchema);
