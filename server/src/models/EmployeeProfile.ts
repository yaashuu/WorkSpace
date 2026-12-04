import { Schema, model, Model, Types, HydratedDocument } from 'mongoose';

export const EMPLOYMENT_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type EmploymentStatus = (typeof EMPLOYMENT_STATUSES)[number];

export const EMPLOYMENT_TYPES = ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN'] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export interface IEmployeeProfile {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  employeeCode: string;
  reportingManagerId: Types.ObjectId | null;
  joiningDate: Date | null;
  employmentStatus: EmploymentStatus;
  employmentType: EmploymentType;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReportingManagerSummary {
  _id: string;
  fullName: string;
  email: string;
  avatarUrl: string | null;
  globalRole: string;
  isActive: boolean;
}

export interface EmployeeProfileResponse {
  _id: string;
  userId: string;
  employeeCode: string;
  reportingManagerId: string | null;
  reportingManager: ReportingManagerSummary | null;
  joiningDate: string | null;
  employmentStatus: EmploymentStatus;
  employmentType: EmploymentType;
  createdAt: string;
  updatedAt: string;
}

const isPopulatedManager = (mgr: any): mgr is Record<string, any> =>
  Boolean(mgr && typeof mgr === 'object' && mgr._id && mgr.fullName && mgr.email);

export const toEmployeeProfileResponse = (profile: any): EmployeeProfileResponse => {
  const rawMgr = profile.reportingManagerId;
  const reportingManagerId = isPopulatedManager(rawMgr)
    ? rawMgr._id.toString()
    : rawMgr
    ? rawMgr.toString()
    : null;

  const reportingManager: ReportingManagerSummary | null = isPopulatedManager(rawMgr)
    ? {
        _id: rawMgr._id.toString(),
        fullName: rawMgr.fullName,
        email: rawMgr.email,
        avatarUrl: rawMgr.avatarUrl ?? null,
        globalRole: rawMgr.globalRole,
        isActive: Boolean(rawMgr.isActive),
      }
    : null;

  const rawUserId =
    profile.userId && typeof profile.userId === 'object' && profile.userId._id
      ? profile.userId._id.toString()
      : profile.userId.toString();

  return {
    _id: profile._id.toString(),
    userId: rawUserId,
    employeeCode: profile.employeeCode,
    reportingManagerId,
    reportingManager,
    joiningDate: profile.joiningDate
      ? profile.joiningDate instanceof Date
        ? profile.joiningDate.toISOString()
        : String(profile.joiningDate)
      : null,
    employmentStatus: profile.employmentStatus,
    employmentType: profile.employmentType ?? 'FULL_TIME',
    createdAt:
      profile.createdAt instanceof Date
        ? profile.createdAt.toISOString()
        : String(profile.createdAt),
    updatedAt:
      profile.updatedAt instanceof Date
        ? profile.updatedAt.toISOString()
        : String(profile.updatedAt),
  };
};

const employeeProfileSchema = new Schema<IEmployeeProfile>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    employeeCode: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
    },
    reportingManagerId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    joiningDate: {
      type: Date,
      default: null,
    },
    employmentStatus: {
      type: String,
      enum: EMPLOYMENT_STATUSES,
      default: 'ACTIVE',
    },
    employmentType: {
      type: String,
      enum: EMPLOYMENT_TYPES,
      default: 'FULL_TIME',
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

employeeProfileSchema.index({ reportingManagerId: 1 });
employeeProfileSchema.index({ employmentStatus: 1 });

export type IEmployeeProfileDocument = HydratedDocument<IEmployeeProfile>;
export type EmployeeProfileModel = Model<IEmployeeProfile>;
export const EmployeeProfile = model<IEmployeeProfile, EmployeeProfileModel>(
  'EmployeeProfile',
  employeeProfileSchema
);
