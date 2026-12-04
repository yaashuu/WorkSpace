import { z } from 'zod';
import {
  LEAVE_DURATION_TYPES,
  LEAVE_STATUSES,
  LEAVE_TYPES,
} from '../models/LeaveRequest';
import { isValidDateString } from '../utils/attendanceTime';

const objectIdRegex = /^[0-9a-fA-F]{24}$/;

const dateStrSchema = z.string().refine(isValidDateString, {
  message: 'Date must be a valid YYYY-MM-DD calendar date',
});

export const applyLeaveSchema = z
  .object({
    leaveType: z.enum(LEAVE_TYPES, {
      message: 'leaveType must be CASUAL_LEAVE, SICK_LEAVE, or UNPAID_LEAVE',
    }),
    startDate: dateStrSchema,
    endDate: dateStrSchema,
    durationType: z.enum(LEAVE_DURATION_TYPES, {
      message: 'durationType must be FULL_DAY or HALF_DAY',
    }),
    reason: z
      .string({ message: 'Reason is required' })
      .trim()
      .min(5, 'Reason must be at least 5 characters')
      .max(500, 'Reason must be at most 500 characters'),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.startDate > data.endDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'startDate cannot be later than endDate',
        path: ['startDate'],
      });
    }
    if (data.durationType === 'HALF_DAY' && data.startDate !== data.endDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Half-day leave requests must cover a single date (startDate must equal endDate)',
        path: ['endDate'],
      });
    }
  });

export const approveLeaveSchema = z.object({}).strict();

export const withdrawLeaveSchema = z.object({}).strict();

export const rejectLeaveSchema = z
  .object({
    rejectionReason: z
      .string({ message: 'Rejection reason is required' })
      .trim()
      .min(5, 'Rejection reason must be at least 5 characters')
      .max(500, 'Rejection reason must be at most 500 characters'),
  })
  .strict();

export const overrideLeaveSchema = z
  .object({
    decision: z.enum(['APPROVED', 'REJECTED'], {
      message: 'Override decision must be APPROVED or REJECTED',
    }),
    overrideReason: z
      .string({ message: 'Override reason is required' })
      .trim()
      .min(5, 'Override reason must be at least 5 characters')
      .max(500, 'Override reason must be at most 500 characters'),
  })
  .strict();

export const cancelLeaveSchema = z
  .object({
    cancellationReason: z
      .string({ message: 'Cancellation reason is required' })
      .trim()
      .min(5, 'Cancellation reason must be at least 5 characters')
      .max(500, 'Cancellation reason must be at most 500 characters'),
  })
  .strict();

const validateOptionalDateRange = (
  data: { startDate?: string; endDate?: string },
  ctx: z.RefinementCtx
): void => {
  if (data.startDate && data.endDate && data.startDate > data.endDate) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'startDate cannot be later than endDate',
      path: ['startDate'],
    });
  }
};

export const myLeaveQuerySchema = z
  .object({
    status: z.enum(LEAVE_STATUSES).optional(),
    leaveType: z.enum(LEAVE_TYPES).optional(),
    startDate: dateStrSchema.optional(),
    endDate: dateStrSchema.optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .superRefine(validateOptionalDateRange);

export const pendingLeaveQuerySchema = z.object({
  leaveType: z.enum(LEAVE_TYPES).optional(),
  scope: z.enum(['ACTIONABLE', 'ALL']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const listLeaveQuerySchema = z
  .object({
    status: z.enum(LEAVE_STATUSES).optional(),
    leaveType: z.enum(LEAVE_TYPES).optional(),
    employeeId: z.string().regex(objectIdRegex, 'Invalid employeeId format').optional(),
    awaitingRole: z.enum(['MANAGER', 'HR_MANAGER', 'ADMIN']).optional(),
    startDate: dateStrSchema.optional(),
    endDate: dateStrSchema.optional(),
    search: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .superRefine(validateOptionalDateRange);
