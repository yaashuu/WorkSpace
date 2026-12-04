import { Schema, model, Model, Types, HydratedDocument } from 'mongoose';
import {
  AttendanceScheduleSnapshot,
  DEFAULT_ATTENDANCE_TIMEZONE,
  FIXED_GRACE_PERIOD_MINUTES,
  formatDurationMinutes,
} from '../utils/attendanceTime';

export const ATTENDANCE_STATUSES = ['PRESENT', 'LATE', 'HALF_DAY', 'ABSENT'] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export const ATTENDANCE_SOURCES = [
  'SELF_SERVICE',
  'AUTO_ABSENT',
  'CORRECTION_REQUEST',
  'HR_MANUAL',
] as const;
export type AttendanceSource = (typeof ATTENDANCE_SOURCES)[number];

export interface IAttendance {
  _id: Types.ObjectId;
  employeeId: Types.ObjectId;
  attendanceDate: string;
  checkInTime: Date | null;
  checkOutTime: Date | null;
  workingDurationMinutes: number;
  status: AttendanceStatus;
  isLate: boolean;
  isHalfDay: boolean;
  isIncomplete: boolean;
  source: AttendanceSource;
  isManuallyCorrected: boolean;
  manualRemarks: string | null;
  correctedBy: Types.ObjectId | null;
  correctedAt: Date | null;
  scheduleSnapshot: AttendanceScheduleSnapshot;
  createdAt: Date;
  updatedAt: Date;
}

export interface AttendanceEmployeeSummary {
  _id: string;
  fullName: string;
  email: string;
  avatarUrl: string | null;
  globalRole: string;
  isActive: boolean;
  employeeCode?: string | null;
}

export interface AttendanceResponse {
  _id: string;
  employeeId: string;
  employee?: AttendanceEmployeeSummary | null;
  attendanceDate: string;
  checkInTime: string | null;
  checkOutTime: string | null;
  workingDurationMinutes: number;
  workingHoursFormatted: string;
  status: AttendanceStatus;
  isLate: boolean;
  isHalfDay: boolean;
  isIncomplete: boolean;
  source: AttendanceSource;
  isManuallyCorrected: boolean;
  manualRemarks: string | null;
  correctedBy: string | null;
  correctedAt: string | null;
  scheduleSnapshot: AttendanceScheduleSnapshot;
  createdAt: string;
  updatedAt: string;
}

const isPopulatedUser = (u: any): u is Record<string, any> =>
  Boolean(u && typeof u === 'object' && u._id && u.fullName && u.email);

export const toAttendanceResponse = (
  record: any,
  employeeCodeByUserId?: Map<string, string>
): AttendanceResponse => {
  const empIdStr = isPopulatedUser(record.employeeId)
    ? record.employeeId._id.toString()
    : record.employeeId.toString();

  const employee: AttendanceEmployeeSummary | null = isPopulatedUser(record.employeeId)
    ? {
        _id: empIdStr,
        fullName: record.employeeId.fullName,
        email: record.employeeId.email,
        avatarUrl: record.employeeId.avatarUrl ?? null,
        globalRole: record.employeeId.globalRole,
        isActive: Boolean(record.employeeId.isActive),
        employeeCode: employeeCodeByUserId?.get(empIdStr) ?? null,
      }
    : null;

  const workingMinutes = Number(record.workingDurationMinutes ?? 0);

  return {
    _id: record._id.toString(),
    employeeId: empIdStr,
    ...(employee ? { employee } : {}),
    attendanceDate: record.attendanceDate,
    checkInTime: record.checkInTime
      ? record.checkInTime instanceof Date
        ? record.checkInTime.toISOString()
        : String(record.checkInTime)
      : null,
    checkOutTime: record.checkOutTime
      ? record.checkOutTime instanceof Date
        ? record.checkOutTime.toISOString()
        : String(record.checkOutTime)
      : null,
    workingDurationMinutes: workingMinutes,
    workingHoursFormatted: formatDurationMinutes(workingMinutes),
    status: record.status,
    isLate: Boolean(record.isLate),
    isHalfDay: Boolean(record.isHalfDay),
    isIncomplete: Boolean(record.isIncomplete),
    source: record.source ?? 'SELF_SERVICE',
    isManuallyCorrected: Boolean(record.isManuallyCorrected),
    manualRemarks: record.manualRemarks ?? null,
    correctedBy: record.correctedBy ? record.correctedBy.toString() : null,
    correctedAt: record.correctedAt
      ? record.correctedAt instanceof Date
        ? record.correctedAt.toISOString()
        : String(record.correctedAt)
      : null,
    scheduleSnapshot: record.scheduleSnapshot ?? {
      timezone: DEFAULT_ATTENDANCE_TIMEZONE,
      officeStartTime: '09:30',
      officeEndTime: '18:30',
      gracePeriodMinutes: FIXED_GRACE_PERIOD_MINUTES,
      scheduledDurationMinutes: 540,
    },
    createdAt:
      record.createdAt instanceof Date
        ? record.createdAt.toISOString()
        : String(record.createdAt),
    updatedAt:
      record.updatedAt instanceof Date
        ? record.updatedAt.toISOString()
        : String(record.updatedAt),
  };
};

const scheduleSnapshotSchema = new Schema<AttendanceScheduleSnapshot>(
  {
    timezone: { type: String, required: true, default: DEFAULT_ATTENDANCE_TIMEZONE },
    officeStartTime: { type: String, required: true, default: '09:30' },
    officeEndTime: { type: String, required: true, default: '18:30' },
    gracePeriodMinutes: {
      type: Number,
      required: true,
      default: FIXED_GRACE_PERIOD_MINUTES,
    },
    scheduledDurationMinutes: { type: Number, required: true, default: 540 },
  },
  { _id: false }
);

const attendanceSchema = new Schema<IAttendance>(
  {
    employeeId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    attendanceDate: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    checkInTime: {
      type: Date,
      default: null,
    },
    checkOutTime: {
      type: Date,
      default: null,
    },
    workingDurationMinutes: {
      type: Number,
      default: 0,
      min: 0,
    },
    status: {
      type: String,
      enum: ATTENDANCE_STATUSES,
      required: true,
    },
    isLate: {
      type: Boolean,
      default: false,
    },
    isHalfDay: {
      type: Boolean,
      default: false,
    },
    isIncomplete: {
      type: Boolean,
      default: false,
    },
    source: {
      type: String,
      enum: ATTENDANCE_SOURCES,
      default: 'SELF_SERVICE',
    },
    isManuallyCorrected: {
      type: Boolean,
      default: false,
    },
    manualRemarks: {
      type: String,
      default: null,
      maxlength: 500,
    },
    correctedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    correctedAt: {
      type: Date,
      default: null,
    },
    scheduleSnapshot: {
      type: scheduleSnapshotSchema,
      required: true,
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

// Enforces one attendance record per employee per local working day atomically
attendanceSchema.index({ employeeId: 1, attendanceDate: 1 }, { unique: true });
attendanceSchema.index({ attendanceDate: 1, status: 1 });
attendanceSchema.index({ employeeId: 1, attendanceDate: -1 });
attendanceSchema.index({ isIncomplete: 1, attendanceDate: -1 });

export type IAttendanceDocument = HydratedDocument<IAttendance>;
export type AttendanceModel = Model<IAttendance>;
export const Attendance = model<IAttendance, AttendanceModel>('Attendance', attendanceSchema);
