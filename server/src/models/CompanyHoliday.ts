import { Schema, model, Model, Types, HydratedDocument } from 'mongoose';

export interface ICompanyHoliday {
  _id: Types.ObjectId;
  date: string;
  name: string;
  description: string;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CompanyHolidayResponse {
  _id: string;
  date: string;
  name: string;
  description: string;
  createdBy: string;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export const toCompanyHolidayResponse = (holiday: ICompanyHoliday): CompanyHolidayResponse => ({
  _id: holiday._id.toString(),
  date: holiday.date,
  name: holiday.name,
  description: holiday.description ?? '',
  createdBy: holiday.createdBy.toString(),
  updatedBy: holiday.updatedBy ? holiday.updatedBy.toString() : null,
  createdAt:
    holiday.createdAt instanceof Date
      ? holiday.createdAt.toISOString()
      : String(holiday.createdAt),
  updatedAt:
    holiday.updatedAt instanceof Date
      ? holiday.updatedAt.toISOString()
      : String(holiday.updatedAt),
});

const companyHolidaySchema = new Schema<ICompanyHoliday>(
  {
    date: {
      type: String,
      required: true,
      unique: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    description: {
      type: String,
      default: '',
      trim: true,
      maxlength: 300,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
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

// Note: date unique index is declared via { unique: true } on the field definition above.

export type ICompanyHolidayDocument = HydratedDocument<ICompanyHoliday>;
export type CompanyHolidayModel = Model<ICompanyHoliday>;
export const CompanyHoliday = model<ICompanyHoliday, CompanyHolidayModel>(
  'CompanyHoliday',
  companyHolidaySchema
);
