import { Schema, model, Model, Types, HydratedDocument } from 'mongoose';
import {
  DEFAULT_ATTENDANCE_TIMEZONE,
  FIXED_GRACE_PERIOD_MINUTES,
} from '../utils/attendanceTime';

export interface IAttendanceSettings {
  _id: Types.ObjectId;
  key: 'DEFAULT';
  timezone: string;
  officeStartTime: string;
  officeEndTime: string;
  gracePeriodMinutes: number;
  scheduledDurationMinutes: number;
  workingDays: number[];
  updatedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AttendanceSettingsResponse {
  _id: string;
  timezone: string;
  officeStartTime: string;
  officeEndTime: string;
  gracePeriodMinutes: number;
  scheduledDurationMinutes: number;
  halfDayThresholdMinutes: number;
  workingDays: number[];
  updatedBy: string | null;
  updatedAt: string;
}

export const toAttendanceSettingsResponse = (
  settings: IAttendanceSettings
): AttendanceSettingsResponse => ({
  _id: settings._id.toString(),
  timezone: settings.timezone,
  officeStartTime: settings.officeStartTime,
  officeEndTime: settings.officeEndTime,
  gracePeriodMinutes: FIXED_GRACE_PERIOD_MINUTES,
  scheduledDurationMinutes: settings.scheduledDurationMinutes,
  halfDayThresholdMinutes: settings.scheduledDurationMinutes * 0.5,
  workingDays: [...settings.workingDays].sort((a, b) => a - b),
  updatedBy: settings.updatedBy ? settings.updatedBy.toString() : null,
  updatedAt:
    settings.updatedAt instanceof Date
      ? settings.updatedAt.toISOString()
      : String(settings.updatedAt),
});

const attendanceSettingsSchema = new Schema<IAttendanceSettings>(
  {
    key: {
      type: String,
      enum: ['DEFAULT'],
      default: 'DEFAULT',
      unique: true,
      required: true,
    },
    timezone: {
      type: String,
      default: DEFAULT_ATTENDANCE_TIMEZONE,
      required: true,
      trim: true,
    },
    officeStartTime: {
      type: String,
      default: '09:30',
      required: true,
    },
    officeEndTime: {
      type: String,
      default: '18:30',
      required: true,
    },
    gracePeriodMinutes: {
      type: Number,
      default: FIXED_GRACE_PERIOD_MINUTES,
      immutable: true,
      required: true,
    },
    scheduledDurationMinutes: {
      type: Number,
      default: 540,
      required: true,
      min: 1,
    },
    workingDays: {
      type: [Number],
      default: [1, 2, 3, 4, 5],
      validate: {
        validator: (days: number[]) =>
          Array.isArray(days) &&
          days.length >= 1 &&
          days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6),
        message: 'workingDays must contain at least one valid weekday index (0-6)',
      },
    },
    updatedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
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

export type IAttendanceSettingsDocument = HydratedDocument<IAttendanceSettings>;
export type AttendanceSettingsModel = Model<IAttendanceSettings>;
export const AttendanceSettings = model<IAttendanceSettings, AttendanceSettingsModel>(
  'AttendanceSettings',
  attendanceSettingsSchema
);
