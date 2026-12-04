export type AttendanceStatus = 'PRESENT' | 'LATE' | 'HALF_DAY' | 'ABSENT';
export type AttendanceSource =
  | 'SELF_SERVICE'
  | 'AUTO_ABSENT'
  | 'CORRECTION_REQUEST'
  | 'HR_MANUAL';
export type CorrectionRequestType =
  | 'MISSED_CHECK_IN'
  | 'MISSED_CHECK_OUT'
  | 'WRONG_TIMESTAMPS'
  | 'MISSING_RECORD';
export type CorrectionRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export const ATTENDANCE_STATUS_LABELS: Record<AttendanceStatus, string> = {
  PRESENT: 'Present',
  LATE: 'Late',
  HALF_DAY: 'Half Day',
  ABSENT: 'Absent',
};

export const CORRECTION_TYPE_LABELS: Record<CorrectionRequestType, string> = {
  MISSED_CHECK_IN: 'Missed Check-In',
  MISSED_CHECK_OUT: 'Missed Check-Out',
  WRONG_TIMESTAMPS: 'Incorrect Timestamps',
  MISSING_RECORD: 'Missing Record',
};

export const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export interface AttendanceScheduleSnapshot {
  timezone: string;
  officeStartTime: string;
  officeEndTime: string;
  gracePeriodMinutes: number;
  scheduledDurationMinutes: number;
}

export interface AttendanceSettings {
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

export interface CompanyHoliday {
  _id: string;
  date: string;
  name: string;
  description: string;
  createdBy: string;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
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

export interface AttendanceRecord {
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

export interface AttendancePagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface TodayAttendanceState {
  todayDate: string;
  timezone: string;
  isWorkingDay: boolean;
  isWeeklyOff: boolean;
  holiday: CompanyHoliday | null;
  officeClosed: boolean;
  hasPendingCorrectionToday: boolean;
  settings: AttendanceSettings;
  record: AttendanceRecord | null;
}

export interface AttendanceCorrectionRequest {
  _id: string;
  employeeId: string;
  employee?: {
    _id: string;
    fullName: string;
    email: string;
    globalRole: string;
    isActive: boolean;
    employeeCode?: string | null;
  } | null;
  attendanceId: string | null;
  attendanceDate: string;
  requestType: CorrectionRequestType;
  requestedCheckInTime: string | null;
  requestedCheckOutTime: string | null;
  reason: string;
  status: CorrectionRequestStatus;
  reviewedBy: string | null;
  reviewer?: {
    _id: string;
    fullName: string;
    email: string;
    globalRole: string;
    isActive: boolean;
  } | null;
  reviewedAt: string | null;
  reviewRemarks: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EmployeeAttendanceBreakdown extends AttendanceSummaryStats {
  employeeId: string;
  fullName: string;
  email: string;
  employeeCode: string | null;
  isActive: boolean;
}

export interface AttendanceReportResponse {
  reportType: 'DAILY' | 'MONTHLY' | 'EMPLOYEE';
  timezone: string;
  records: AttendanceRecord[];
  pagination: AttendancePagination;
  summary: AttendanceSummaryStats;
  employeeBreakdown: EmployeeAttendanceBreakdown[];
}

export interface AutoAbsentReconciliationResult {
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
