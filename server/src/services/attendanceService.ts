import { Types } from 'mongoose';
import {
  Attendance,
  AttendanceStatus,
  IAttendanceDocument,
  toAttendanceResponse,
  AttendanceResponse,
} from '../models/Attendance';
import {
  AttendanceSettings,
  IAttendanceSettingsDocument,
} from '../models/AttendanceSettings';
import { CompanyHoliday } from '../models/CompanyHoliday';
import { EmployeeProfile } from '../models/EmployeeProfile';
import { HrAuditLog } from '../models/HrAuditLog';
import { LeaveRequest } from '../models/LeaveRequest';
import { User } from '../models/User';
import { AppError } from '../errors/AppError';
import {
  AttendanceScheduleSnapshot,
  DEFAULT_ATTENDANCE_TIMEZONE,
  FIXED_GRACE_PERIOD_MINUTES,
  formatDurationMinutes,
  getLocalDateParts,
  getLocalDateString,
  getLocalDayOfWeek,
  getMonthDateBounds,
  isValidHHmm,
  localDateTimeToUtcDate,
  parseHHmmToMinutes,
} from '../utils/attendanceTime';
import { withManagerLock } from '../utils/managerLock';

const AUTO_ABSENT_INTERVAL_MS = 5 * 60 * 1000;
let autoAbsentTimer: NodeJS.Timeout | null = null;
let isAutoAbsentTickRunning = false;

export const escapeRegex = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const getOrCreateAttendanceSettings = async (): Promise<IAttendanceSettingsDocument> => {
  const settings = await AttendanceSettings.findOneAndUpdate(
    { key: 'DEFAULT' },
    {
      $setOnInsert: {
        key: 'DEFAULT',
        timezone: DEFAULT_ATTENDANCE_TIMEZONE,
        officeStartTime: '09:30',
        officeEndTime: '18:30',
        gracePeriodMinutes: FIXED_GRACE_PERIOD_MINUTES,
        scheduledDurationMinutes: 540,
        workingDays: [1, 2, 3, 4, 5],
        updatedBy: null,
      },
    },
    { upsert: true, returnDocument: 'after' }
  );
  return settings!;
};

export const toScheduleSnapshot = (
  settings: Pick<
    IAttendanceSettingsDocument,
    | 'timezone'
    | 'officeStartTime'
    | 'officeEndTime'
    | 'gracePeriodMinutes'
    | 'scheduledDurationMinutes'
  >
): AttendanceScheduleSnapshot => ({
  timezone: settings.timezone,
  officeStartTime: settings.officeStartTime,
  officeEndTime: settings.officeEndTime,
  gracePeriodMinutes: FIXED_GRACE_PERIOD_MINUTES,
  scheduledDurationMinutes: settings.scheduledDurationMinutes,
});

/**
 * Parses HH:mm or ISO-8601 datetime string relative to attendanceDate in company timezone,
 * ensuring the resolved instant actually lies on attendanceDate in the company timezone.
 */
export const parseTimeOnAttendanceDate = (
  rawTime: string,
  attendanceDate: string,
  timeZone: string,
  fieldName: string
): Date => {
  let resolved: Date;
  if (isValidHHmm(rawTime)) {
    resolved = localDateTimeToUtcDate(attendanceDate, timeZone, rawTime, 0);
  } else {
    const parsedMs = Date.parse(rawTime);
    if (Number.isNaN(parsedMs)) {
      throw new AppError(`Invalid timestamp provided for ${fieldName}`, 400, 'VALIDATION_ERROR');
    }
    resolved = new Date(parsedMs);
  }

  const resolvedLocalDate = getLocalDateString(resolved, timeZone);
  if (resolvedLocalDate !== attendanceDate) {
    throw new AppError(
      `${fieldName} must fall on attendance date ${attendanceDate} (${timeZone})`,
      400,
      'DATE_TIMESTAMP_MISMATCH'
    );
  }

  return resolved;
};

export interface AttendanceSummaryStats {
  totalRecords: number;
  presentCount: number;
  lateCount: number;
  halfDayCount: number;
  absentCount: number;
  incompleteCount: number;
  totalWorkingMinutes: number;
  totalWorkingFormatted: string;
}

export const computeAttendanceSummary = (
  records: Array<{
    status: AttendanceStatus;
    isLate: boolean;
    isHalfDay: boolean;
    isIncomplete: boolean;
    workingDurationMinutes: number;
  }>
): AttendanceSummaryStats => {
  let presentCount = 0;
  let lateCount = 0;
  let halfDayCount = 0;
  let absentCount = 0;
  let incompleteCount = 0;
  let totalWorkingMinutes = 0;

  for (const r of records) {
    if (r.status === 'PRESENT') presentCount++;
    if (r.status === 'ABSENT') absentCount++;
    if (r.status === 'HALF_DAY' || r.isHalfDay) halfDayCount++;
    if (r.isLate) lateCount++;
    if (r.isIncomplete) incompleteCount++;
    totalWorkingMinutes += Number(r.workingDurationMinutes ?? 0);
  }

  return {
    totalRecords: records.length,
    presentCount,
    lateCount,
    halfDayCount,
    absentCount,
    incompleteCount,
    totalWorkingMinutes,
    totalWorkingFormatted: formatDurationMinutes(totalWorkingMinutes),
  };
};

export interface QueryAttendanceParams {
  allowedEmployeeIds?: Types.ObjectId[];
  employeeId?: string;
  date?: string;
  month?: string;
  startDate?: string;
  endDate?: string;
  status?: AttendanceStatus;
  incompleteOnly?: boolean;
  search?: string;
  page?: number;
  limit?: number;
  paginate?: boolean;
}

export const queryAttendanceWithSummary = async (params: QueryAttendanceParams): Promise<{
  records: AttendanceResponse[];
  allFilteredRaw: IAttendanceDocument[];
  total: number;
  pagination: { page: number; limit: number; total: number; totalPages: number };
  summary: AttendanceSummaryStats;
  employeeCodeByUserId: Map<string, string>;
}> => {
  const filter: Record<string, unknown> = {};

  if (params.allowedEmployeeIds) {
    if (params.allowedEmployeeIds.length === 0) {
      return {
        records: [],
        allFilteredRaw: [],
        total: 0,
        pagination: { page: params.page ?? 1, limit: params.limit ?? 20, total: 0, totalPages: 1 },
        summary: computeAttendanceSummary([]),
        employeeCodeByUserId: new Map(),
      };
    }
    filter.employeeId = { $in: params.allowedEmployeeIds };
  }

  if (params.employeeId) {
    const targetObjId = new Types.ObjectId(params.employeeId);
    if (
      params.allowedEmployeeIds &&
      !params.allowedEmployeeIds.some((id) => id.equals(targetObjId))
    ) {
      return {
        records: [],
        allFilteredRaw: [],
        total: 0,
        pagination: { page: params.page ?? 1, limit: params.limit ?? 20, total: 0, totalPages: 1 },
        summary: computeAttendanceSummary([]),
        employeeCodeByUserId: new Map(),
      };
    }
    filter.employeeId = targetObjId;
  }

  if (params.date) {
    filter.attendanceDate = params.date;
  } else if (params.month) {
    const bounds = getMonthDateBounds(params.month);
    filter.attendanceDate = { $gte: bounds.startDate, $lte: bounds.endDate };
  } else if (params.startDate || params.endDate) {
    const range: Record<string, string> = {};
    if (params.startDate) range.$gte = params.startDate;
    if (params.endDate) range.$lte = params.endDate;
    filter.attendanceDate = range;
  }

  if (params.status) {
    filter.status = params.status;
  }

  if (params.incompleteOnly) {
    filter.isIncomplete = true;
  }

  // Optional search across employee name, email, or employeeCode
  if (params.search && params.search.trim().length > 0) {
    const regex = new RegExp(escapeRegex(params.search.trim()), 'i');
    const [matchedUsers, matchedProfiles] = await Promise.all([
      User.find({ $or: [{ fullName: regex }, { email: regex }] }).select('_id').lean(),
      EmployeeProfile.find({ employeeCode: regex }).select('userId').lean(),
    ]);

    const matchedIdSet = new Set<string>();
    for (const u of matchedUsers) matchedIdSet.add(u._id.toString());
    for (const p of matchedProfiles) matchedIdSet.add(p.userId.toString());

    const matchedIds = Array.from(matchedIdSet)
      .filter((idStr) => {
        if (params.employeeId && idStr !== params.employeeId) return false;
        if (
          params.allowedEmployeeIds &&
          !params.allowedEmployeeIds.some((aid) => aid.toString() === idStr)
        ) {
          return false;
        }
        return true;
      })
      .map((idStr) => new Types.ObjectId(idStr));

    if (matchedIds.length === 0) {
      return {
        records: [],
        allFilteredRaw: [],
        total: 0,
        pagination: { page: params.page ?? 1, limit: params.limit ?? 20, total: 0, totalPages: 1 },
        summary: computeAttendanceSummary([]),
        employeeCodeByUserId: new Map(),
      };
    }

    filter.employeeId = { $in: matchedIds };
  }

  const docs = await Attendance.find(filter)
    .populate('employeeId', 'fullName email avatarUrl globalRole isActive')
    .sort({ attendanceDate: -1, createdAt: -1 });

  const empIds = Array.from(
    new Set(
      docs.map((d: any) =>
        d.employeeId && d.employeeId._id
          ? d.employeeId._id.toString()
          : d.employeeId.toString()
      )
    )
  ).map((id) => new Types.ObjectId(id));

  const profiles =
    empIds.length > 0
      ? await EmployeeProfile.find({ userId: { $in: empIds } })
          .select('userId employeeCode')
          .lean()
      : [];
  const employeeCodeByUserId = new Map<string, string>();
  for (const p of profiles) {
    employeeCodeByUserId.set(p.userId.toString(), p.employeeCode);
  }

  const summary = computeAttendanceSummary(docs);
  const total = docs.length;
  const shouldPaginate = params.paginate !== false;
  const page = params.page ?? 1;
  const limit = params.limit ?? 20;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const pagedDocs = shouldPaginate ? docs.slice((page - 1) * limit, page * limit) : docs;

  return {
    records: pagedDocs.map((d) => toAttendanceResponse(d, employeeCodeByUserId)),
    allFilteredRaw: docs,
    total,
    pagination: {
      page,
      limit,
      total,
      totalPages,
    },
    summary,
    employeeCodeByUserId,
  };
};

export interface AutoAbsentRunResult {
  date: string;
  timezone: string;
  markedCount: number;
  skippedExistingCount: number;
  skippedReason:
    | 'BEFORE_OFFICE_CLOSING_TIME'
    | 'WEEKLY_OFF_DAY'
    | 'COMPANY_HOLIDAY'
    | null;
  holidayName?: string | null;
}

/**
 * Idempotent, concurrency-safe automatic absent marking job.
 * Multi-instance safe via unique index + atomic $setOnInsert upsert and
 * conditional audit creation only when a new record was actually inserted.
 */
export const runAutoAbsentMarking = async (options?: {
  targetDate?: string;
  now?: Date;
  actorId?: Types.ObjectId | null;
  enforceClosingTimeForToday?: boolean;
  throwIfBeforeClosing?: boolean;
}): Promise<AutoAbsentRunResult> => {
  const settings = await getOrCreateAttendanceSettings();
  const now = options?.now ?? new Date();
  const localNow = getLocalDateParts(now, settings.timezone);
  const dateStr = options?.targetDate ?? localNow.dateStr;

  if (dateStr > localNow.dateStr) {
    throw new AppError(
      `Cannot mark absent for a future date (${dateStr})`,
      400,
      'FUTURE_DATE_NOT_ALLOWED'
    );
  }

  const lockKey = `auto-absent:${dateStr}`;
  return withManagerLock([lockKey], async () => {
    const enforceClosing = options?.enforceClosingTimeForToday !== false;
    if (dateStr === localNow.dateStr && enforceClosing) {
      const closingMinutes = parseHHmmToMinutes(settings.officeEndTime);
      if (localNow.minutesSinceMidnight < closingMinutes) {
        if (options?.throwIfBeforeClosing) {
          throw new AppError(
            `Cannot mark absent for today (${dateStr}) before configured closing time (${settings.officeEndTime} ${settings.timezone})`,
            400,
            'BEFORE_OFFICE_CLOSING_TIME'
          );
        }
        return {
          date: dateStr,
          timezone: settings.timezone,
          markedCount: 0,
          skippedExistingCount: 0,
          skippedReason: 'BEFORE_OFFICE_CLOSING_TIME',
        };
      }
    }

    const dayOfWeek = getLocalDayOfWeek(dateStr);
    if (!settings.workingDays.includes(dayOfWeek)) {
      return {
        date: dateStr,
        timezone: settings.timezone,
        markedCount: 0,
        skippedExistingCount: 0,
        skippedReason: 'WEEKLY_OFF_DAY',
      };
    }

    const holiday = await CompanyHoliday.findOne({ date: dateStr }).select('name').lean();
    if (holiday) {
      return {
        date: dateStr,
        timezone: settings.timezone,
        markedCount: 0,
        skippedExistingCount: 0,
        skippedReason: 'COMPANY_HOLIDAY',
        holidayName: holiday.name,
      };
    }

    // Eligible employees: ACTIVE employment profile AND active non-ADMIN user account
    const activeProfiles = await EmployeeProfile.find({ employmentStatus: 'ACTIVE' })
      .select('userId')
      .lean();
    const activeProfileUserIds = activeProfiles.map((p) => p.userId);
    if (activeProfileUserIds.length === 0) {
      return {
        date: dateStr,
        timezone: settings.timezone,
        markedCount: 0,
        skippedExistingCount: 0,
        skippedReason: null,
      };
    }

    const eligibleUsers = await User.find({
      _id: { $in: activeProfileUserIds },
      isActive: true,
      globalRole: { $ne: 'ADMIN' },
    })
      .select('_id')
      .lean();

    if (eligibleUsers.length === 0) {
      return {
        date: dateStr,
        timezone: settings.timezone,
        markedCount: 0,
        skippedExistingCount: 0,
        skippedReason: null,
      };
    }

    const fallbackAdmin =
      options?.actorId ??
      (await User.findOne({ globalRole: 'ADMIN', isActive: true }).select('_id').lean())?._id ??
      null;

    // Only APPROVED leave whose historical eligibleDates contains dateStr suppresses automatic ABSENT marking.
    // Never substitute startDate/endDate or recalculate historical eligibleDates from current settings/holidays.
    const approvedLeaves = await LeaveRequest.find({
      status: 'APPROVED',
      employeeId: { $in: eligibleUsers.map((u) => u._id) },
      eligibleDates: dateStr,
    })
      .select('employeeId eligibleDates')
      .lean();

    const approvedLeaveUserIds = new Set<string>();
    for (const leave of approvedLeaves) {
      if (
        leave?.employeeId &&
        Array.isArray(leave.eligibleDates) &&
        leave.eligibleDates.includes(dateStr)
      ) {
        approvedLeaveUserIds.add(leave.employeeId.toString());
      }
    }

    const snapshot = toScheduleSnapshot(settings);
    let markedCount = 0;
    let skippedExistingCount = 0;

    for (const emp of eligibleUsers) {
      if (approvedLeaveUserIds.has(emp._id.toString())) {
        skippedExistingCount++;
        continue;
      }

      // Atomic upsert ensures concurrent instances or simultaneous check-ins cannot duplicate or overwrite
      const upsertResult = await Attendance.updateOne(
        {
          employeeId: emp._id,
          attendanceDate: dateStr,
        },
        {
          $setOnInsert: {
            employeeId: emp._id,
            attendanceDate: dateStr,
            checkInTime: null,
            checkOutTime: null,
            workingDurationMinutes: 0,
            status: 'ABSENT',
            isLate: false,
            isHalfDay: false,
            isIncomplete: false,
            source: 'AUTO_ABSENT',
            isManuallyCorrected: false,
            manualRemarks: null,
            correctedBy: null,
            correctedAt: null,
            scheduleSnapshot: snapshot,
          },
        },
        { upsert: true }
      );

      if (upsertResult.upsertedId) {
        markedCount++;
        await HrAuditLog.create({
          actorId: fallbackAdmin ?? emp._id,
          targetUserId: emp._id,
          action: 'ATTENDANCE_AUTO_ABSENT_MARKED',
          entityType: 'ATTENDANCE',
          entityId: upsertResult.upsertedId,
          metadata: {
            attendanceDate: dateStr,
            status: 'ABSENT',
            triggeredBy: options?.actorId ? 'HR_RECONCILE' : 'SCHEDULER',
          },
        }).catch(() => {});
      } else {
        skippedExistingCount++;
      }
    }

    return {
      date: dateStr,
      timezone: settings.timezone,
      markedCount,
      skippedExistingCount,
      skippedReason: null,
    };
  });
};

export const startAttendanceScheduler = (): void => {
  if (autoAbsentTimer || process.env.NODE_ENV === 'test') {
    return;
  }

  autoAbsentTimer = setInterval(async () => {
    if (isAutoAbsentTickRunning) return;
    isAutoAbsentTickRunning = true;
    try {
      await runAutoAbsentMarking({ enforceClosingTimeForToday: true });
    } catch (err) {
      console.error('Attendance auto-absent scheduler tick error:', (err as Error).message);
    } finally {
      isAutoAbsentTickRunning = false;
    }
  }, AUTO_ABSENT_INTERVAL_MS);

  autoAbsentTimer.unref();
};

export const stopAttendanceScheduler = (): void => {
  if (autoAbsentTimer) {
    clearInterval(autoAbsentTimer);
    autoAbsentTimer = null;
  }
};
