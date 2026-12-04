import { z } from 'zod';
import { ATTENDANCE_STATUSES } from '../models/Attendance';
import {
  CORRECTION_REQUEST_STATUSES,
  CORRECTION_REQUEST_TYPES,
} from '../models/AttendanceCorrectionRequest';
import {
  isValidDateString,
  isValidHHmm,
  isValidIanaTimezone,
  parseHHmmToMinutes,
} from '../utils/attendanceTime';

const objectIdRegex = /^[0-9a-fA-F]{24}$/;
const monthRegex = /^\d{4}-(0[1-9]|1[0-2])$/;
const isoDateTimeRegex =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export const isValidTimeOrIsoInput = (val: string): boolean => {
  if (isValidHHmm(val)) return true;
  if (isoDateTimeRegex.test(val) && !Number.isNaN(Date.parse(val))) return true;
  return false;
};

const timeOrIsoSchema = z
  .string()
  .refine(isValidTimeOrIsoInput, {
    message: 'Time must be HH:mm (24-hour) or valid ISO-8601 datetime',
  })
  .optional()
  .nullable();

const dateStrSchema = z.string().refine(isValidDateString, {
  message: 'Date must be a valid YYYY-MM-DD calendar date',
});

const hhmmSchema = z.string().refine(isValidHHmm, {
  message: 'Time must be formatted as HH:mm (00:00 to 23:59)',
});

export const emptyAttendancePunchSchema = z.object({}).strict();

export const updateAttendanceSettingsSchema = z
  .object({
    officeStartTime: hhmmSchema,
    officeEndTime: hhmmSchema,
    workingDays: z
      .array(z.number().int().min(0).max(6))
      .min(1, 'At least one working day must be selected'),
    timezone: z
      .string()
      .trim()
      .refine(isValidIanaTimezone, {
        message: 'Invalid IANA timezone identifier',
      })
      .optional(),
  })
  .strict()
  .refine(
    (data) => parseHHmmToMinutes(data.officeEndTime) > parseHHmmToMinutes(data.officeStartTime),
    {
      message: 'Office closing time must be later than office start time',
      path: ['officeEndTime'],
    }
  );

export const createHolidaySchema = z
  .object({
    date: dateStrSchema,
    name: z
      .string({ message: 'Holiday name is required' })
      .trim()
      .min(2, 'Holiday name must be at least 2 characters')
      .max(100, 'Holiday name must be at most 100 characters'),
    description: z.string().trim().max(300).optional().default(''),
  })
  .strict();

export const updateHolidaySchema = z
  .object({
    date: dateStrSchema.optional(),
    name: z.string().trim().min(2).max(100).optional(),
    description: z.string().trim().max(300).optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one holiday field must be provided for update',
  });

export const submitCorrectionSchema = z
  .object({
    attendanceDate: dateStrSchema,
    requestType: z.enum(CORRECTION_REQUEST_TYPES),
    requestedCheckInTime: timeOrIsoSchema,
    requestedCheckOutTime: timeOrIsoSchema,
    reason: z
      .string({ message: 'Reason is required' })
      .trim()
      .min(5, 'Reason must be at least 5 characters')
      .max(500, 'Reason must be at most 500 characters'),
  })
  .strict();

export const reviewCorrectionSchema = z
  .object({
    decision: z.enum(['APPROVED', 'REJECTED']),
    reviewRemarks: z.string().trim().max(500).optional(),
  })
  .strict();

export const createManualAttendanceSchema = z
  .object({
    employeeId: z
      .string({ message: 'employeeId is required' })
      .regex(objectIdRegex, 'employeeId must be a valid MongoDB ObjectId'),
    attendanceDate: dateStrSchema,
    checkInTime: timeOrIsoSchema,
    checkOutTime: timeOrIsoSchema,
    status: z.enum(ATTENDANCE_STATUSES).optional(),
    manualRemarks: z.string().trim().max(500).optional(),
  })
  .strict();

export const updateManualAttendanceSchema = z
  .object({
    checkInTime: timeOrIsoSchema,
    checkOutTime: timeOrIsoSchema,
    status: z.enum(ATTENDANCE_STATUSES).optional(),
    manualRemarks: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for manual correction',
  });

export const reconcileAbsentSchema = z
  .object({
    date: dateStrSchema.optional(),
  })
  .strict();

const booleanQueryParam = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

const validateDateFilterCombinations = (
  data: {
    date?: string;
    month?: string;
    startDate?: string;
    endDate?: string;
  },
  ctx: z.RefinementCtx
): void => {
  if (data.date && (data.month || data.startDate || data.endDate)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'date filter cannot be combined with month or date-range filters',
      path: ['date'],
    });
  }
  if (data.month && (data.startDate || data.endDate)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'month filter cannot be combined with startDate or endDate filters',
      path: ['month'],
    });
  }
  if (data.startDate && data.endDate && data.startDate > data.endDate) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'startDate cannot be later than endDate',
      path: ['startDate'],
    });
  }
};

export const myAttendanceQuerySchema = z
  .object({
    month: z.string().regex(monthRegex, 'month must be YYYY-MM').optional(),
    startDate: dateStrSchema.optional(),
    endDate: dateStrSchema.optional(),
    status: z.enum(ATTENDANCE_STATUSES).optional(),
    incompleteOnly: booleanQueryParam,
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(31),
  })
  .superRefine(validateDateFilterCombinations);

export const myCorrectionsQuerySchema = z.object({
  status: z.enum(CORRECTION_REQUEST_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const adminCorrectionsQuerySchema = z
  .object({
    status: z.enum(CORRECTION_REQUEST_STATUSES).optional(),
    employeeId: z.string().regex(objectIdRegex).optional(),
    startDate: dateStrSchema.optional(),
    endDate: dateStrSchema.optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .superRefine(validateDateFilterCombinations);

export const attendanceListQuerySchema = z
  .object({
    date: dateStrSchema.optional(),
    month: z.string().regex(monthRegex, 'month must be YYYY-MM').optional(),
    startDate: dateStrSchema.optional(),
    endDate: dateStrSchema.optional(),
    employeeId: z.string().regex(objectIdRegex).optional(),
    status: z.enum(ATTENDANCE_STATUSES).optional(),
    incompleteOnly: booleanQueryParam,
    search: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .superRefine(validateDateFilterCombinations);

export const attendanceReportQuerySchema = z
  .object({
    reportType: z.enum(['DAILY', 'MONTHLY', 'EMPLOYEE']).optional().default('MONTHLY'),
    date: dateStrSchema.optional(),
    month: z.string().regex(monthRegex, 'month must be YYYY-MM').optional(),
    startDate: dateStrSchema.optional(),
    endDate: dateStrSchema.optional(),
    employeeId: z.string().regex(objectIdRegex).optional(),
    status: z.enum(ATTENDANCE_STATUSES).optional(),
    incompleteOnly: booleanQueryParam,
    search: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .superRefine(validateDateFilterCombinations);

export const attendanceExportQuerySchema = z
  .object({
    format: z.enum(['csv', 'xlsx']).default('csv'),
    date: dateStrSchema.optional(),
    month: z.string().regex(monthRegex, 'month must be YYYY-MM').optional(),
    startDate: dateStrSchema.optional(),
    endDate: dateStrSchema.optional(),
    employeeId: z.string().regex(objectIdRegex).optional(),
    status: z.enum(ATTENDANCE_STATUSES).optional(),
    incompleteOnly: booleanQueryParam,
    search: z.string().trim().max(100).optional(),
  })
  .superRefine(validateDateFilterCombinations);
