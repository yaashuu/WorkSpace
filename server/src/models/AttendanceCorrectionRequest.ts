import { Schema, model, Model, Types, HydratedDocument } from 'mongoose';

export const CORRECTION_REQUEST_TYPES = [
  'MISSED_CHECK_IN',
  'MISSED_CHECK_OUT',
  'WRONG_TIMESTAMPS',
  'MISSING_RECORD',
] as const;
export type CorrectionRequestType = (typeof CORRECTION_REQUEST_TYPES)[number];

export const CORRECTION_REQUEST_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type CorrectionRequestStatus = (typeof CORRECTION_REQUEST_STATUSES)[number];

export interface IAttendanceCorrectionRequest {
  _id: Types.ObjectId;
  employeeId: Types.ObjectId;
  attendanceId: Types.ObjectId | null;
  attendanceDate: string;
  requestType: CorrectionRequestType;
  requestedCheckInTime: Date | null;
  requestedCheckOutTime: Date | null;
  reason: string;
  status: CorrectionRequestStatus;
  reviewedBy: Types.ObjectId | null;
  reviewedAt: Date | null;
  reviewRemarks: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CorrectionRequestUserSummary {
  _id: string;
  fullName: string;
  email: string;
  globalRole: string;
  isActive: boolean;
  employeeCode?: string | null;
}

export interface AttendanceCorrectionRequestResponse {
  _id: string;
  employeeId: string;
  employee?: CorrectionRequestUserSummary | null;
  attendanceId: string | null;
  attendanceDate: string;
  requestType: CorrectionRequestType;
  requestedCheckInTime: string | null;
  requestedCheckOutTime: string | null;
  reason: string;
  status: CorrectionRequestStatus;
  reviewedBy: string | null;
  reviewer?: CorrectionRequestUserSummary | null;
  reviewedAt: string | null;
  reviewRemarks: string | null;
  createdAt: string;
  updatedAt: string;
}

const isPopulatedUser = (u: any): u is Record<string, any> =>
  Boolean(u && typeof u === 'object' && u._id && u.fullName && u.email);

export const toCorrectionRequestResponse = (
  reqDoc: any,
  employeeCodeByUserId?: Map<string, string>
): AttendanceCorrectionRequestResponse => {
  const empIdStr = isPopulatedUser(reqDoc.employeeId)
    ? reqDoc.employeeId._id.toString()
    : reqDoc.employeeId.toString();

  const revIdStr = isPopulatedUser(reqDoc.reviewedBy)
    ? reqDoc.reviewedBy._id.toString()
    : reqDoc.reviewedBy
    ? reqDoc.reviewedBy.toString()
    : null;

  return {
    _id: reqDoc._id.toString(),
    employeeId: empIdStr,
    employee: isPopulatedUser(reqDoc.employeeId)
      ? {
          _id: empIdStr,
          fullName: reqDoc.employeeId.fullName,
          email: reqDoc.employeeId.email,
          globalRole: reqDoc.employeeId.globalRole,
          isActive: Boolean(reqDoc.employeeId.isActive),
          employeeCode: employeeCodeByUserId?.get(empIdStr) ?? null,
        }
      : null,
    attendanceId: reqDoc.attendanceId ? reqDoc.attendanceId.toString() : null,
    attendanceDate: reqDoc.attendanceDate,
    requestType: reqDoc.requestType,
    requestedCheckInTime: reqDoc.requestedCheckInTime
      ? reqDoc.requestedCheckInTime instanceof Date
        ? reqDoc.requestedCheckInTime.toISOString()
        : String(reqDoc.requestedCheckInTime)
      : null,
    requestedCheckOutTime: reqDoc.requestedCheckOutTime
      ? reqDoc.requestedCheckOutTime instanceof Date
        ? reqDoc.requestedCheckOutTime.toISOString()
        : String(reqDoc.requestedCheckOutTime)
      : null,
    reason: reqDoc.reason,
    status: reqDoc.status,
    reviewedBy: revIdStr,
    reviewer: isPopulatedUser(reqDoc.reviewedBy)
      ? {
          _id: revIdStr!,
          fullName: reqDoc.reviewedBy.fullName,
          email: reqDoc.reviewedBy.email,
          globalRole: reqDoc.reviewedBy.globalRole,
          isActive: Boolean(reqDoc.reviewedBy.isActive),
        }
      : null,
    reviewedAt: reqDoc.reviewedAt
      ? reqDoc.reviewedAt instanceof Date
        ? reqDoc.reviewedAt.toISOString()
        : String(reqDoc.reviewedAt)
      : null,
    reviewRemarks: reqDoc.reviewRemarks ?? null,
    createdAt:
      reqDoc.createdAt instanceof Date
        ? reqDoc.createdAt.toISOString()
        : String(reqDoc.createdAt),
    updatedAt:
      reqDoc.updatedAt instanceof Date
        ? reqDoc.updatedAt.toISOString()
        : String(reqDoc.updatedAt),
  };
};

const attendanceCorrectionRequestSchema = new Schema<IAttendanceCorrectionRequest>(
  {
    employeeId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    attendanceId: {
      type: Schema.Types.ObjectId,
      ref: 'Attendance',
      default: null,
    },
    attendanceDate: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    requestType: {
      type: String,
      enum: CORRECTION_REQUEST_TYPES,
      required: true,
    },
    requestedCheckInTime: {
      type: Date,
      default: null,
    },
    requestedCheckOutTime: {
      type: Date,
      default: null,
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
      enum: CORRECTION_REQUEST_STATUSES,
      default: 'PENDING',
    },
    reviewedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    reviewRemarks: {
      type: String,
      default: null,
      maxlength: 500,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (_doc, ret) => {
        delete (ret as Record<string, unknown>).__v;
        return ret;
      },
    },
  }
);

// Prevent duplicate pending correction requests for the same employee and date atomically
attendanceCorrectionRequestSchema.index(
  { employeeId: 1, attendanceDate: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'PENDING' },
  }
);
attendanceCorrectionRequestSchema.index({ status: 1, createdAt: -1 });
attendanceCorrectionRequestSchema.index({ employeeId: 1, createdAt: -1 });

export type IAttendanceCorrectionRequestDocument =
  HydratedDocument<IAttendanceCorrectionRequest>;
export type AttendanceCorrectionRequestModel = Model<IAttendanceCorrectionRequest>;
export const AttendanceCorrectionRequest = model<
  IAttendanceCorrectionRequest,
  AttendanceCorrectionRequestModel
>('AttendanceCorrectionRequest', attendanceCorrectionRequestSchema);
