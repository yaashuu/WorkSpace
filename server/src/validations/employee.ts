import { z } from 'zod';
import { GLOBAL_ROLES } from '../models/User';
import { EMPLOYMENT_TYPES } from '../models/EmployeeProfile';
import { HR_AUDIT_ACTIONS } from '../models/HrAuditLog';
import { passwordPolicySchema } from './auth';

const objectIdRegex = /^[0-9a-fA-F]{24}$/;
const dateOnlyRegex = /^\d{4}-\d{2}-\d{2}$/;
const isoDateTimeRegex =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export const isValidJoiningDateString = (value: string): boolean => {
  if (!dateOnlyRegex.test(value) && !isoDateTimeRegex.test(value)) {
    return false;
  }

  const [yearStr, monthStr, dayStr] = value.slice(0, 10).split('-');
  const year = Number.parseInt(yearStr, 10);
  const month = Number.parseInt(monthStr, 10);
  const day = Number.parseInt(dayStr, 10);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }

  const utcCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  ) {
    return false;
  }

  return !Number.isNaN(Date.parse(value));
};

const joiningDateSchema = z
  .string()
  .refine(isValidJoiningDateString, {
    message: 'joiningDate must be a valid YYYY-MM-DD or ISO-8601 date string',
  })
  .optional()
  .nullable();

export const createEmployeeSchema = z
  .object({
    fullName: z
      .string({ message: 'Full name is required' })
      .trim()
      .min(2, 'Full name must be at least 2 characters long')
      .max(100, 'Full name must be at most 100 characters long'),
    email: z
      .string({ message: 'Email is required' })
      .email('Please provide a valid email address')
      .trim()
      .toLowerCase()
      .max(255, 'Email cannot exceed 255 characters'),
    globalRole: z.enum(GLOBAL_ROLES, {
      message: 'Role must be one of ADMIN, HR_MANAGER, MANAGER, or EMPLOYEE',
    }),
    temporaryPassword: passwordPolicySchema,
    reportingManagerId: z
      .string()
      .regex(objectIdRegex, 'reportingManagerId must be a valid MongoDB ObjectId')
      .optional()
      .nullable(),
    joiningDate: joiningDateSchema,
    employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
  })
  .strict();

export const updateEmployeeSchema = z
  .object({
    fullName: z
      .string()
      .trim()
      .min(2, 'Full name must be at least 2 characters long')
      .max(100, 'Full name must be at most 100 characters long')
      .optional(),
    globalRole: z
      .enum(GLOBAL_ROLES, {
        message: 'Role must be one of ADMIN, HR_MANAGER, MANAGER, or EMPLOYEE',
      })
      .optional(),
    isActive: z.boolean().optional(),
    reportingManagerId: z
      .string()
      .regex(objectIdRegex, 'reportingManagerId must be a valid MongoDB ObjectId')
      .optional()
      .nullable(),
    joiningDate: joiningDateSchema,
    employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });

export const assignReportingManagerSchema = z
  .object({
    reportingManagerId: z
      .string()
      .regex(objectIdRegex, 'reportingManagerId must be a valid MongoDB ObjectId')
      .nullable(),
  })
  .strict();

export const updateMyProfileSchema = z
  .object({
    fullName: z
      .string()
      .trim()
      .min(2, 'Full name must be at least 2 characters long')
      .max(100, 'Full name must be at most 100 characters long')
      .optional(),
    email: z
      .string()
      .email('Please provide a valid email address')
      .trim()
      .toLowerCase()
      .max(255, 'Email cannot exceed 255 characters')
      .optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one permitted field (fullName or email) must be provided for update',
  });

export const MANAGER_RELATIONSHIP_FILTERS = ['DIRECT_REPORT', 'PROJECT_MEMBER', 'BOTH'] as const;

export const listEmployeesQuerySchema = z.object({
  role: z.enum(GLOBAL_ROLES).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
  relationship: z.enum(MANAGER_RELATIONSHIP_FILTERS).optional(),
  search: z.string().trim().max(100).optional(),
  sortBy: z.enum(['fullName', 'joiningDate', 'createdAt']).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const myTeamQuerySchema = z.object({
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
  relationship: z.enum(MANAGER_RELATIONSHIP_FILTERS).optional(),
  search: z.string().trim().max(100).optional(),
});

export const listHrAuditLogsQuerySchema = z.object({
  targetUserId: z.string().regex(objectIdRegex).optional(),
  action: z.enum(HR_AUDIT_ACTIONS).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export type CreateEmployeeInput = z.infer<typeof createEmployeeSchema>;
export type UpdateEmployeeInput = z.infer<typeof updateEmployeeSchema>;
export type UpdateMyProfileInput = z.infer<typeof updateMyProfileSchema>;
export type AssignReportingManagerInput = z.infer<typeof assignReportingManagerSchema>;
