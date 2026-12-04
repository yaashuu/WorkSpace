import { apiClient, ApiClientError, getToken } from './api';
import {
  AttendanceCorrectionRequest,
  AttendancePagination,
  AttendanceRecord,
  AttendanceReportResponse,
  AttendanceSettings,
  AttendanceStatus,
  AttendanceSummaryStats,
  AutoAbsentReconciliationResult,
  CompanyHoliday,
  CorrectionRequestStatus,
  CorrectionRequestType,
  TodayAttendanceState,
} from '../types/attendance';

interface ApiResponse<T> {
  success: boolean;
  data: T;
  timestamp: string;
}

export interface AttendanceQueryParams {
  date?: string;
  month?: string;
  startDate?: string;
  endDate?: string;
  employeeId?: string;
  status?: AttendanceStatus;
  incompleteOnly?: boolean;
  search?: string;
  page?: number;
  limit?: number;
}

const buildQuery = (params?: object): string => {
  const qs = new URLSearchParams();
  if (!params) return '';
  for (const [key, val] of Object.entries(params as Record<string, unknown>)) {
    if (val !== undefined && val !== '') {
      qs.set(key, String(val));
    }
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
};

export const formatDateTimeInTz = (isoString: string | null | undefined, tz = 'Asia/Kolkata'): string => {
  if (!isoString) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: tz,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(isoString));
  } catch {
    return new Date(isoString).toLocaleString();
  }
};

export const formatTimeOnlyInTz = (isoString: string | null | undefined, tz = 'Asia/Kolkata'): string => {
  if (!isoString) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }).format(new Date(isoString));
  } catch {
    return new Date(isoString).toLocaleTimeString();
  }
};

export const toHHmmInTz = (isoString: string | null | undefined, tz = 'Asia/Kolkata'): string => {
  if (!isoString) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(isoString));
    const hour = parts.find((p) => p.type === 'hour')?.value ?? '00';
    const minute = parts.find((p) => p.type === 'minute')?.value ?? '00';
    return `${hour}:${minute}`;
  } catch {
    return '';
  }
};

export const getLocalDateStringInTz = (date: Date = new Date(), tz = 'Asia/Kolkata'): string => {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (year && month && day) {
      return `${year}-${month}-${day}`;
    }
  } catch {
    // fallback below
  }
  const offsetDate = new Date(date.getTime() + 330 * 60 * 1000);
  return offsetDate.toISOString().slice(0, 10);
};

export const getLocalMonthStringInTz = (date: Date = new Date(), tz = 'Asia/Kolkata'): string =>
  getLocalDateStringInTz(date, tz).slice(0, 7);

export const attendanceApi = {
  async getMyToday(): Promise<TodayAttendanceState> {
    const res = await apiClient<ApiResponse<TodayAttendanceState>>('/attendance/me/today');
    return res.data;
  },

  async checkIn(): Promise<AttendanceRecord> {
    const res = await apiClient<ApiResponse<{ record: AttendanceRecord }>>('/attendance/check-in', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    return res.data.record;
  },

  async checkOut(): Promise<AttendanceRecord> {
    const res = await apiClient<ApiResponse<{ record: AttendanceRecord }>>('/attendance/check-out', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    return res.data.record;
  },

  async getMyHistory(params?: AttendanceQueryParams): Promise<{
    records: AttendanceRecord[];
    pagination: AttendancePagination;
    summary: AttendanceSummaryStats;
  }> {
    const res = await apiClient<
      ApiResponse<{
        records: AttendanceRecord[];
        pagination: AttendancePagination;
        summary: AttendanceSummaryStats;
      }>
    >(`/attendance/me${buildQuery(params)}`);
    return res.data;
  },

  async getTeamAttendance(params?: AttendanceQueryParams): Promise<{
    records: AttendanceRecord[];
    pagination: AttendancePagination;
    summary: AttendanceSummaryStats;
    directReportsCount: number;
  }> {
    const res = await apiClient<
      ApiResponse<{
        records: AttendanceRecord[];
        pagination: AttendancePagination;
        summary: AttendanceSummaryStats;
        directReportsCount: number;
      }>
    >(`/attendance/team${buildQuery(params)}`);
    return res.data;
  },

  async listAttendance(params?: AttendanceQueryParams): Promise<{
    records: AttendanceRecord[];
    pagination: AttendancePagination;
    summary: AttendanceSummaryStats;
  }> {
    const res = await apiClient<
      ApiResponse<{
        records: AttendanceRecord[];
        pagination: AttendancePagination;
        summary: AttendanceSummaryStats;
      }>
    >(`/attendance${buildQuery(params)}`);
    return res.data;
  },

  async createManualAttendance(input: {
    employeeId: string;
    attendanceDate: string;
    checkInTime?: string | null;
    checkOutTime?: string | null;
    status?: AttendanceStatus;
    manualRemarks?: string;
  }): Promise<AttendanceRecord> {
    const res = await apiClient<ApiResponse<{ record: AttendanceRecord }>>('/attendance', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.data.record;
  },

  async updateManualAttendance(
    id: string,
    input: {
      checkInTime?: string | null;
      checkOutTime?: string | null;
      status?: AttendanceStatus;
      manualRemarks?: string;
    }
  ): Promise<AttendanceRecord> {
    const res = await apiClient<ApiResponse<{ record: AttendanceRecord }>>(`/attendance/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
    return res.data.record;
  },

  async submitCorrection(input: {
    attendanceDate: string;
    requestType: CorrectionRequestType;
    requestedCheckInTime?: string | null;
    requestedCheckOutTime?: string | null;
    reason: string;
  }): Promise<AttendanceCorrectionRequest> {
    const res = await apiClient<ApiResponse<{ correctionRequest: AttendanceCorrectionRequest }>>(
      '/attendance/corrections',
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
    return res.data.correctionRequest;
  },

  async getMyCorrections(params?: {
    status?: CorrectionRequestStatus;
    page?: number;
    limit?: number;
  }): Promise<{
    correctionRequests: AttendanceCorrectionRequest[];
    pagination: AttendancePagination;
  }> {
    const res = await apiClient<
      ApiResponse<{
        correctionRequests: AttendanceCorrectionRequest[];
        pagination: AttendancePagination;
      }>
    >(`/attendance/corrections/me${buildQuery(params)}`);
    return res.data;
  },

  async listAllCorrections(params?: {
    status?: CorrectionRequestStatus;
    employeeId?: string;
    startDate?: string;
    endDate?: string;
    page?: number;
    limit?: number;
  }): Promise<{
    correctionRequests: AttendanceCorrectionRequest[];
    pagination: AttendancePagination;
  }> {
    const res = await apiClient<
      ApiResponse<{
        correctionRequests: AttendanceCorrectionRequest[];
        pagination: AttendancePagination;
      }>
    >(`/attendance/corrections${buildQuery(params)}`);
    return res.data;
  },

  async reviewCorrection(
    id: string,
    input: { decision: 'APPROVED' | 'REJECTED'; reviewRemarks?: string }
  ): Promise<{
    correctionRequest: AttendanceCorrectionRequest;
    attendanceRecord: AttendanceRecord | null;
  }> {
    const res = await apiClient<
      ApiResponse<{
        correctionRequest: AttendanceCorrectionRequest;
        attendanceRecord: AttendanceRecord | null;
      }>
    >(`/attendance/corrections/${id}/review`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
    return res.data;
  },

  async getSettings(): Promise<AttendanceSettings> {
    const res = await apiClient<ApiResponse<{ settings: AttendanceSettings }>>(
      '/attendance/settings'
    );
    return res.data.settings;
  },

  async updateSettings(input: {
    officeStartTime: string;
    officeEndTime: string;
    workingDays: number[];
    timezone?: string;
  }): Promise<AttendanceSettings> {
    const res = await apiClient<ApiResponse<{ settings: AttendanceSettings }>>(
      '/attendance/settings',
      {
        method: 'PUT',
        body: JSON.stringify(input),
      }
    );
    return res.data.settings;
  },

  async listHolidays(): Promise<CompanyHoliday[]> {
    const res = await apiClient<ApiResponse<{ holidays: CompanyHoliday[]; total: number }>>(
      '/attendance/holidays'
    );
    return res.data.holidays;
  },

  async createHoliday(input: {
    date: string;
    name: string;
    description?: string;
  }): Promise<CompanyHoliday> {
    const res = await apiClient<ApiResponse<{ holiday: CompanyHoliday }>>('/attendance/holidays', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.data.holiday;
  },

  async updateHoliday(
    id: string,
    input: { date?: string; name?: string; description?: string }
  ): Promise<CompanyHoliday> {
    const res = await apiClient<ApiResponse<{ holiday: CompanyHoliday }>>(
      `/attendance/holidays/${id}`,
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      }
    );
    return res.data.holiday;
  },

  async deleteHoliday(id: string): Promise<void> {
    await apiClient(`/attendance/holidays/${id}`, { method: 'DELETE' });
  },

  async reconcileAbsent(date?: string): Promise<AutoAbsentReconciliationResult> {
    const res = await apiClient<ApiResponse<{ reconciliation: AutoAbsentReconciliationResult }>>(
      '/attendance/reconcile-absent',
      {
        method: 'POST',
        body: JSON.stringify(date ? { date } : {}),
      }
    );
    return res.data.reconciliation;
  },

  async getReport(
    params: AttendanceQueryParams & { reportType?: 'DAILY' | 'MONTHLY' | 'EMPLOYEE' }
  ): Promise<AttendanceReportResponse> {
    const res = await apiClient<ApiResponse<AttendanceReportResponse>>(
      `/attendance/reports${buildQuery(params)}`
    );
    return res.data;
  },

  async downloadReportExport(
    params: AttendanceQueryParams & { format: 'csv' | 'xlsx' }
  ): Promise<string> {
    const qs = buildQuery(params);
    const token = getToken();
    const res = await fetch(`/api/v1/attendance/reports/export${qs}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });

    if (!res.ok) {
      let msg = `Export failed with status ${res.status}`;
      try {
        const errJson = await res.json();
        msg = errJson?.error?.message || msg;
      } catch {
        // fallback message
      }
      throw new ApiClientError(msg, res.status, 'EXPORT_ERROR');
    }

    const blob = await res.blob();
    const disposition = res.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="([^"]+)"/);
    const filename = match?.[1] || `attendance-report.${params.format}`;

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return filename;
  },
};
