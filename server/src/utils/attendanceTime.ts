export const DEFAULT_ATTENDANCE_TIMEZONE = 'Asia/Kolkata';
export const FIXED_GRACE_PERIOD_MINUTES = 15;
export const HALF_DAY_DURATION_RATIO = 0.5;

export type AttendanceStatusValue = 'PRESENT' | 'LATE' | 'HALF_DAY' | 'ABSENT';

export interface AttendanceScheduleSnapshot {
  timezone: string;
  officeStartTime: string;
  officeEndTime: string;
  gracePeriodMinutes: number;
  scheduledDurationMinutes: number;
}

export interface LocalDateTimeParts {
  dateStr: string;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  minutesSinceMidnight: number;
  dayOfWeek: number;
}

export const isValidIanaTimezone = (timeZone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
};

export const isValidDateString = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [yStr, mStr, dStr] = value.split('-');
  const year = Number.parseInt(yStr, 10);
  const month = Number.parseInt(mStr, 10);
  const day = Number.parseInt(dStr, 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
};

export const isValidHHmm = (value: string): boolean =>
  /^([01]\d|2[0-3]):([0-5]\d)$/.test(value);

export const parseHHmmToMinutes = (hhmm: string): number => {
  const [hStr, mStr] = hhmm.split(':');
  return Number.parseInt(hStr, 10) * 60 + Number.parseInt(mStr, 10);
};

export const getLocalDayOfWeek = (dateStr: string): number => {
  const [yStr, mStr, dStr] = dateStr.split('-');
  return new Date(
    Date.UTC(
      Number.parseInt(yStr, 10),
      Number.parseInt(mStr, 10) - 1,
      Number.parseInt(dStr, 10)
    )
  ).getUTCDay();
};

export const getLocalDateParts = (
  date: Date,
  timeZone: string = DEFAULT_ATTENDANCE_TIMEZONE
): LocalDateTimeParts => {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  const parts = formatter.formatToParts(date);
  const byType = new Map<string, string>();
  for (const part of parts) {
    byType.set(part.type, part.value);
  }

  const year = Number.parseInt(byType.get('year') || '1970', 10);
  const month = Number.parseInt(byType.get('month') || '1', 10);
  const day = Number.parseInt(byType.get('day') || '1', 10);
  const hour = Number.parseInt(byType.get('hour') || '0', 10);
  const minute = Number.parseInt(byType.get('minute') || '0', 10);
  const second = Number.parseInt(byType.get('second') || '0', 10);

  const dateStr = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(
    day
  ).padStart(2, '0')}`;

  return {
    dateStr,
    year,
    month,
    day,
    hour,
    minute,
    second,
    minutesSinceMidnight: hour * 60 + minute,
    dayOfWeek: getLocalDayOfWeek(dateStr),
  };
};

export const getLocalDateString = (
  date: Date,
  timeZone: string = DEFAULT_ATTENDANCE_TIMEZONE
): string => getLocalDateParts(date, timeZone).dateStr;

/**
 * Converts a company-local date (YYYY-MM-DD) and wall-clock time (HH:mm or HH:mm:ss)
 * in the given IANA timezone to the exact UTC Date.
 */
export const localDateTimeToUtcDate = (
  dateStr: string,
  timeZone: string,
  hhmm: string,
  seconds = 0
): Date => {
  const [yStr, mStr, dStr] = dateStr.split('-');
  const [hStr, minStr] = hhmm.split(':');
  const year = Number.parseInt(yStr, 10);
  const month = Number.parseInt(mStr, 10);
  const day = Number.parseInt(dStr, 10);
  const hour = Number.parseInt(hStr, 10);
  const minute = Number.parseInt(minStr, 10);

  const targetWallMs = Date.UTC(year, month - 1, day, hour, minute, seconds, 0);

  // First pass estimate
  let candidate = targetWallMs;
  for (let pass = 0; pass < 2; pass++) {
    const parts = getLocalDateParts(new Date(candidate), timeZone);
    const localWallMs = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
      0
    );
    candidate += targetWallMs - localWallMs;
  }

  return new Date(candidate);
};

export const formatDurationMinutes = (minutes: number): string => {
  const safe = Math.max(0, Math.floor(minutes));
  const hrs = Math.floor(safe / 60);
  const mins = safe % 60;
  return `${hrs}h ${mins}m`;
};

export const formatTimestampInTimezone = (
  date: Date | null | undefined,
  timeZone: string = DEFAULT_ATTENDANCE_TIMEZONE
): string => {
  if (!date) return '';
  const parts = getLocalDateParts(date, timeZone);
  return `${parts.dateStr} ${String(parts.hour).padStart(2, '0')}:${String(
    parts.minute
  ).padStart(2, '0')}:${String(parts.second).padStart(2, '0')}`;
};

export const calculateAttendanceMetrics = (params: {
  attendanceDate: string;
  checkInTime: Date | null;
  checkOutTime: Date | null;
  schedule: AttendanceScheduleSnapshot;
  overrideStatus?: AttendanceStatusValue | null;
}): {
  workingDurationMinutes: number;
  status: AttendanceStatusValue;
  isLate: boolean;
  isHalfDay: boolean;
  isIncomplete: boolean;
} => {
  const { attendanceDate, checkInTime, checkOutTime, schedule, overrideStatus } = params;

  if (!checkInTime && !checkOutTime) {
    return {
      workingDurationMinutes: 0,
      status: overrideStatus ?? 'ABSENT',
      isLate: false,
      isHalfDay: false,
      isIncomplete: false,
    };
  }

  if (!checkInTime && checkOutTime) {
    return {
      workingDurationMinutes: 0,
      status: overrideStatus ?? 'HALF_DAY',
      isLate: false,
      isHalfDay: true,
      isIncomplete: true,
    };
  }

  // checkInTime is non-null from here
  const startUtc = localDateTimeToUtcDate(
    attendanceDate,
    schedule.timezone,
    schedule.officeStartTime,
    0
  );
  const graceCutoffMs =
    startUtc.getTime() + schedule.gracePeriodMinutes * 60 * 1000;
  const isLate = checkInTime!.getTime() > graceCutoffMs;

  if (!checkOutTime) {
    // Checked in without check-out yet (incomplete record — NOT auto-marked ABSENT or HALF_DAY)
    return {
      workingDurationMinutes: 0,
      status: overrideStatus ?? (isLate ? 'LATE' : 'PRESENT'),
      isLate,
      isHalfDay: false,
      isIncomplete: true,
    };
  }

  const diffMs = checkOutTime.getTime() - checkInTime!.getTime();
  const workingDurationMinutes = Math.max(0, Math.floor(diffMs / 60000));
  const halfDayThresholdMinutes = schedule.scheduledDurationMinutes * HALF_DAY_DURATION_RATIO;
  const isHalfDay = workingDurationMinutes < halfDayThresholdMinutes;

  let derivedStatus: AttendanceStatusValue;
  if (isHalfDay) {
    derivedStatus = 'HALF_DAY';
  } else if (isLate) {
    derivedStatus = 'LATE';
  } else {
    derivedStatus = 'PRESENT';
  }

  return {
    workingDurationMinutes,
    status: overrideStatus ?? derivedStatus,
    isLate,
    isHalfDay: overrideStatus === 'HALF_DAY' ? true : isHalfDay,
    isIncomplete: false,
  };
};

export const getMonthDateBounds = (monthStr: string): { startDate: string; endDate: string } => {
  const [yStr, mStr] = monthStr.split('-');
  const year = Number.parseInt(yStr, 10);
  const month = Number.parseInt(mStr, 10);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    startDate: `${monthStr}-01`,
    endDate: `${monthStr}-${String(lastDay).padStart(2, '0')}`,
  };
};

/**
 * Returns the current calendar month (YYYY-MM) in Asia/Kolkata for bounded default exports.
 */
export const getDefaultExportMonth = (now: Date = new Date()): string =>
  getLocalDateString(now, DEFAULT_ATTENDANCE_TIMEZONE).slice(0, 7);

/**
 * Enumerates inclusive YYYY-MM-DD calendar date strings from startDate to endDate.
 */
export const enumerateDateStrings = (startDate: string, endDate: string): string[] => {
  const [sy, sm, sd] = startDate.split('-').map((v) => Number.parseInt(v, 10));
  const [ey, em, ed] = endDate.split('-').map((v) => Number.parseInt(v, 10));
  const cursor = new Date(Date.UTC(sy, sm - 1, sd));
  const endMs = Date.UTC(ey, em - 1, ed);
  const dates: string[] = [];

  while (cursor.getTime() <= endMs) {
    dates.push(
      `${String(cursor.getUTCFullYear()).padStart(4, '0')}-${String(
        cursor.getUTCMonth() + 1
      ).padStart(2, '0')}-${String(cursor.getUTCDate()).padStart(2, '0')}`
    );
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
};
