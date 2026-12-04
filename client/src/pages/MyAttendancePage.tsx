import React, { useState, useEffect, useCallback } from 'react';
import {
  Clock,
  LogIn,
  LogOut,
  Calendar,
  AlertCircle,
  CheckCircle2,
  FileEdit,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Info,
} from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { Spinner } from '../components/ui/Spinner';
import { EmptyState } from '../components/ui/EmptyState';
import { ApiClientError } from '../lib/api';
import {
  attendanceApi,
  formatTimeOnlyInTz,
  formatDateTimeInTz,
  getLocalMonthStringInTz,
  toHHmmInTz,
} from '../lib/attendanceApi';
import {
  ATTENDANCE_STATUS_LABELS,
  AttendanceCorrectionRequest,
  AttendancePagination,
  AttendanceRecord,
  AttendanceStatus,
  AttendanceSummaryStats,
  CORRECTION_TYPE_LABELS,
  CorrectionRequestStatus,
  CorrectionRequestType,
  TodayAttendanceState,
} from '../types/attendance';

export type MyAttendanceTab = 'today' | 'history' | 'corrections';

export interface MyAttendancePageProps {
  initialTab?: MyAttendanceTab;
  onTabChange?: (tab: MyAttendanceTab) => void;
  onTriggerToast: (
    type: 'success' | 'error' | 'warning' | 'info',
    title: string,
    message?: string
  ) => void;
}

const getStatusBadgeVariant = (
  status: AttendanceStatus
): 'success' | 'warning' | 'error' | 'neutral' | 'primary' => {
  switch (status) {
    case 'PRESENT':
      return 'success';
    case 'LATE':
      return 'warning';
    case 'HALF_DAY':
      return 'primary';
    case 'ABSENT':
      return 'error';
    default:
      return 'neutral';
  }
};

const getCorrectionBadgeVariant = (
  status: CorrectionRequestStatus
): 'warning' | 'success' | 'error' => {
  if (status === 'APPROVED') return 'success';
  if (status === 'REJECTED') return 'error';
  return 'warning';
};

export const MyAttendancePage: React.FC<MyAttendancePageProps> = ({
  initialTab = 'today',
  onTabChange,
  onTriggerToast,
}) => {
  const [activeTab, setActiveTab] = useState<MyAttendanceTab>(initialTab);
  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const switchTab = (tab: MyAttendanceTab) => {
    setActiveTab(tab);
    onTabChange?.(tab);
  };

  // Today state
  const [todayState, setTodayState] = useState<TodayAttendanceState | null>(null);
  const [isLoadingToday, setIsLoadingToday] = useState(true);
  const [todayError, setTodayError] = useState<string | null>(null);
  const [isPunching, setIsPunching] = useState(false);

  // History state
  const currentMonthDefault = getLocalMonthStringInTz();
  const [monthFilter, setMonthFilter] = useState(currentMonthDefault);
  const [statusFilter, setStatusFilter] = useState<AttendanceStatus | 'ALL'>('ALL');
  const [incompleteOnly, setIncompleteOnly] = useState(false);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyRecords, setHistoryRecords] = useState<AttendanceRecord[]>([]);
  const [historyPagination, setHistoryPagination] = useState<AttendancePagination>({
    page: 1,
    limit: 15,
    total: 0,
    totalPages: 1,
  });
  const [historySummary, setHistorySummary] = useState<AttendanceSummaryStats>({
    totalRecords: 0,
    presentCount: 0,
    lateCount: 0,
    halfDayCount: 0,
    absentCount: 0,
    incompleteCount: 0,
    totalWorkingMinutes: 0,
    totalWorkingFormatted: '0h 0m',
  });
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // Corrections state
  const [corrections, setCorrections] = useState<AttendanceCorrectionRequest[]>([]);
  const [corrStatusFilter, setCorrStatusFilter] = useState<CorrectionRequestStatus | 'ALL'>('ALL');
  const [corrPage, setCorrPage] = useState(1);
  const [corrPagination, setCorrPagination] = useState<AttendancePagination>({
    page: 1,
    limit: 15,
    total: 0,
    totalPages: 1,
  });
  const [isLoadingCorrections, setIsLoadingCorrections] = useState(false);

  // Request correction modal state
  const [isCorrectionOpen, setIsCorrectionOpen] = useState(false);
  const [corrDate, setCorrDate] = useState('');
  const [corrType, setCorrType] = useState<CorrectionRequestType>('MISSED_CHECK_OUT');
  const [corrCheckIn, setCorrCheckIn] = useState('');
  const [corrCheckOut, setCorrCheckOut] = useState('');
  const [corrReason, setCorrReason] = useState('');
  const [corrError, setCorrError] = useState<string | null>(null);
  const [isSubmittingCorr, setIsSubmittingCorr] = useState(false);

  const loadToday = useCallback(async () => {
    setIsLoadingToday(true);
    setTodayError(null);
    try {
      const data = await attendanceApi.getMyToday();
      setTodayState(data);
    } catch (err) {
      setTodayError(err instanceof ApiClientError ? err.message : 'Failed to load attendance');
    } finally {
      setIsLoadingToday(false);
    }
  }, []);

  const loadHistory = useCallback(async () => {
    setIsLoadingHistory(true);
    setHistoryError(null);
    try {
      const data = await attendanceApi.getMyHistory({
        month: monthFilter || undefined,
        status: statusFilter !== 'ALL' ? statusFilter : undefined,
        incompleteOnly: incompleteOnly || undefined,
        page: historyPage,
        limit: 15,
      });
      setHistoryRecords(data.records);
      setHistoryPagination(data.pagination);
      setHistorySummary(data.summary);
    } catch (err) {
      setHistoryError(err instanceof ApiClientError ? err.message : 'Failed to load history');
    } finally {
      setIsLoadingHistory(false);
    }
  }, [monthFilter, statusFilter, incompleteOnly, historyPage]);

  const loadCorrections = useCallback(async () => {
    setIsLoadingCorrections(true);
    try {
      const data = await attendanceApi.getMyCorrections({
        status: corrStatusFilter !== 'ALL' ? corrStatusFilter : undefined,
        page: corrPage,
        limit: 15,
      });
      setCorrections(data.correctionRequests);
      setCorrPagination(data.pagination);
    } catch (err) {
      onTriggerToast(
        'error',
        'Corrections Unavailable',
        err instanceof Error ? err.message : 'Failed to load correction requests'
      );
    } finally {
      setIsLoadingCorrections(false);
    }
  }, [corrStatusFilter, corrPage, onTriggerToast]);

  useEffect(() => {
    loadToday();
  }, [loadToday]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    if (activeTab === 'corrections') {
      loadCorrections();
    }
  }, [activeTab, loadCorrections]);

  const handleCheckIn = async () => {
    setIsPunching(true);
    try {
      await attendanceApi.checkIn();
      onTriggerToast('success', 'Checked In', 'Your check-in has been recorded.');
      await Promise.all([loadToday(), loadHistory()]);
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Failed to check in';
      onTriggerToast('error', 'Check-In Blocked', msg);
      await loadToday();
    } finally {
      setIsPunching(false);
    }
  };

  const handleCheckOut = async () => {
    setIsPunching(true);
    try {
      const rec = await attendanceApi.checkOut();
      onTriggerToast(
        'success',
        'Checked Out',
        `Recorded ${rec.workingHoursFormatted} (${ATTENDANCE_STATUS_LABELS[rec.status]}).`
      );
      await Promise.all([loadToday(), loadHistory()]);
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Failed to check out';
      onTriggerToast('error', 'Check-Out Blocked', msg);
      await loadToday();
    } finally {
      setIsPunching(false);
    }
  };

  const openCorrectionModalForRecord = (record?: AttendanceRecord | null, fallbackDate?: string) => {
    const tz = record?.scheduleSnapshot?.timezone || todayState?.timezone || 'Asia/Kolkata';
    setCorrDate(record?.attendanceDate || fallbackDate || todayState?.todayDate || '');
    setCorrType(
      record
        ? record.isIncomplete
          ? 'MISSED_CHECK_OUT'
          : record.status === 'ABSENT'
          ? 'MISSING_RECORD'
          : 'WRONG_TIMESTAMPS'
        : 'MISSING_RECORD'
    );
    setCorrCheckIn(record?.checkInTime ? toHHmmInTz(record.checkInTime, tz) : '');
    setCorrCheckOut(record?.checkOutTime ? toHHmmInTz(record.checkOutTime, tz) : '');
    setCorrReason('');
    setCorrError(null);
    setIsCorrectionOpen(true);
  };

  const handleSubmitCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    setCorrError(null);

    if (!corrDate) {
      setCorrError('Please select an attendance date.');
      return;
    }
    if (corrReason.trim().length < 5) {
      setCorrError('Please provide a clear reason (at least 5 characters).');
      return;
    }

    setIsSubmittingCorr(true);
    try {
      await attendanceApi.submitCorrection({
        attendanceDate: corrDate,
        requestType: corrType,
        requestedCheckInTime: corrCheckIn || null,
        requestedCheckOutTime: corrCheckOut || null,
        reason: corrReason.trim(),
      });
      onTriggerToast(
        'success',
        'Correction Submitted',
        `Your request for ${corrDate} has been sent to HR/Admin for review.`
      );
      setIsCorrectionOpen(false);
      await Promise.all([loadToday(), loadCorrections()]);
      switchTab('corrections');
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : 'Failed to submit correction request';
      setCorrError(msg);
    } finally {
      setIsSubmittingCorr(false);
    }
  };

  const todayRecord = todayState?.record ?? null;
  const canCheckIn = Boolean(todayState) && !todayRecord;
  const canCheckOut = Boolean(todayRecord && todayRecord.checkInTime && !todayRecord.checkOutTime);
  const tz = todayState?.timezone || 'Asia/Kolkata';

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-card flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Clock className="w-5 h-5 text-primary" />
            My Attendance &amp; Corrections
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Mark daily check-in/check-out, monitor working hours, and submit attendance correction requests.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              loadToday();
              loadHistory();
              if (activeTab === 'corrections') loadCorrections();
            }}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => openCorrectionModalForRecord(todayRecord, todayState?.todayDate)}
            leftIcon={<FileEdit className="w-3.5 h-3.5" />}
          >
            Request Correction
          </Button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-slate-200 overflow-x-auto">
        {(
          [
            { id: 'today', label: "Today's Attendance" },
            { id: 'history', label: 'Attendance History' },
            { id: 'corrections', label: 'My Correction Requests' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => switchTab(tab.id)}
            className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === tab.id
                ? 'border-primary text-primary'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* TAB 1: TODAY */}
      {activeTab === 'today' && (
        <>
          {isLoadingToday ? (
            <div className="flex items-center justify-center p-16 text-slate-500 gap-2">
              <Spinner size="md" />
              <span className="text-xs">Loading today&apos;s attendance status...</span>
            </div>
          ) : todayError || !todayState ? (
            <div className="p-6 bg-red-50 border border-red-200 rounded-xl flex items-center justify-between text-xs text-red-700">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-red-500" />
                <span>{todayError || 'Unable to load today attendance.'}</span>
              </div>
              <Button size="sm" variant="outline" onClick={loadToday}>
                Retry
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {/* Punch Card */}
              <Card className="p-6 lg:col-span-2 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                      Attendance Date ({tz})
                    </div>
                    <h2 className="text-lg font-extrabold text-slate-900 mt-0.5 flex items-center gap-2">
                      <Calendar className="w-4 h-4 text-primary" />
                      {todayState.todayDate}
                    </h2>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {todayState.holiday && (
                      <Badge variant="primary" size="sm">
                        Holiday: {todayState.holiday.name}
                      </Badge>
                    )}
                    {!todayState.holiday && todayState.isWeeklyOff && (
                      <Badge variant="neutral" size="sm">
                        Weekly Off Day
                      </Badge>
                    )}
                    {todayRecord ? (
                      <>
                        <Badge variant={getStatusBadgeVariant(todayRecord.status)} size="sm" dot>
                          {ATTENDANCE_STATUS_LABELS[todayRecord.status]}
                        </Badge>
                        {todayRecord.isLate && todayRecord.status !== 'LATE' && (
                          <Badge variant="warning" size="sm">
                            Late Arrival
                          </Badge>
                        )}
                        {todayRecord.isHalfDay && todayRecord.status !== 'HALF_DAY' && (
                          <Badge variant="primary" size="sm">
                            Half Day
                          </Badge>
                        )}
                        {todayRecord.isIncomplete && (
                          <Badge variant="warning" size="sm">
                            Incomplete (Awaiting Check-Out)
                          </Badge>
                        )}
                      </>
                    ) : (
                      <Badge variant="neutral" size="sm">
                        Not Checked In Yet
                      </Badge>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
                    <div className="text-[11px] font-semibold text-slate-500">Check-In Time</div>
                    <div className="text-base font-bold text-slate-900 mt-1">
                      {formatTimeOnlyInTz(todayRecord?.checkInTime, tz)}
                    </div>
                  </div>
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
                    <div className="text-[11px] font-semibold text-slate-500">Check-Out Time</div>
                    <div className="text-base font-bold text-slate-900 mt-1">
                      {formatTimeOnlyInTz(todayRecord?.checkOutTime, tz)}
                    </div>
                  </div>
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
                    <div className="text-[11px] font-semibold text-slate-500">Working Hours</div>
                    <div className="text-base font-bold text-primary mt-1">
                      {todayRecord
                        ? todayRecord.isIncomplete
                          ? 'In Progress'
                          : todayRecord.workingHoursFormatted
                        : '0h 0m'}
                    </div>
                  </div>
                </div>

                {todayRecord?.isIncomplete && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-center gap-2">
                    <Info className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>
                      You checked in at {formatTimeOnlyInTz(todayRecord.checkInTime, tz)}. Remember to Check Out before leaving so working hours are finalized.
                    </span>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100">
                  <Button
                    variant="primary"
                    size="md"
                    disabled={!canCheckIn || isPunching}
                    isLoading={isPunching && canCheckIn}
                    onClick={handleCheckIn}
                    leftIcon={<LogIn className="w-4 h-4" />}
                  >
                    {todayRecord?.checkInTime ? 'Checked In' : 'Check In'}
                  </Button>

                  <Button
                    variant="secondary"
                    size="md"
                    disabled={!canCheckOut || isPunching}
                    isLoading={isPunching && canCheckOut}
                    onClick={handleCheckOut}
                    leftIcon={<LogOut className="w-4 h-4" />}
                  >
                    {todayRecord?.checkOutTime ? 'Checked Out' : 'Check Out'}
                  </Button>

                  {todayRecord && !canCheckIn && !canCheckOut && (
                    <span className="text-xs text-slate-500 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      Attendance actions completed for {todayState.todayDate}.
                    </span>
                  )}
                </div>
              </Card>

              {/* Schedule Info & Monthly Snapshot */}
              <div className="space-y-4">
                <Card className="p-5 space-y-3">
                  <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                    Company Office Schedule
                  </h3>
                  <div className="space-y-2 text-xs">
                    <div className="flex justify-between py-1.5 border-b border-slate-100">
                      <span className="text-slate-500">Office Hours</span>
                      <span className="font-semibold text-slate-800">
                        {todayState.settings.officeStartTime} – {todayState.settings.officeEndTime}
                      </span>
                    </div>
                    <div className="flex justify-between py-1.5 border-b border-slate-100">
                      <span className="text-slate-500">Grace Period</span>
                      <span className="font-semibold text-slate-800">
                        {todayState.settings.gracePeriodMinutes} mins (Fixed)
                      </span>
                    </div>
                    <div className="flex justify-between py-1.5">
                      <span className="text-slate-500">Half-Day Below</span>
                      <span className="font-semibold text-slate-800">
                        50% ({Math.round(todayState.settings.halfDayThresholdMinutes)} mins)
                      </span>
                    </div>
                  </div>
                </Card>

                <Card className="p-5 space-y-3">
                  <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                    This Month Summary ({monthFilter})
                  </h3>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="p-2.5 rounded-lg bg-slate-50">
                      <div className="text-slate-500 text-[11px]">Working Hours</div>
                      <div className="font-bold text-slate-900 mt-0.5">
                        {historySummary.totalWorkingFormatted}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-emerald-50/70">
                      <div className="text-emerald-700 text-[11px]">Present Days</div>
                      <div className="font-bold text-emerald-800 mt-0.5">
                        {historySummary.presentCount}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-amber-50/70">
                      <div className="text-amber-700 text-[11px]">Late Arrivals</div>
                      <div className="font-bold text-amber-800 mt-0.5">
                        {historySummary.lateCount}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-red-50/70">
                      <div className="text-red-700 text-[11px]">Absent Days</div>
                      <div className="font-bold text-red-800 mt-0.5">
                        {historySummary.absentCount}
                      </div>
                    </div>
                  </div>
                </Card>
              </div>
            </div>
          )}
        </>
      )}

      {/* TAB 2: ATTENDANCE HISTORY */}
      {activeTab === 'history' && (
        <div className="space-y-5">
          {/* Summary Bar */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Card className="p-4">
              <div className="text-[11px] font-semibold text-slate-500 uppercase">Total Hours</div>
              <div className="text-xl font-extrabold text-primary mt-1">
                {historySummary.totalWorkingFormatted}
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-[11px] font-semibold text-slate-500 uppercase">Present</div>
              <div className="text-xl font-extrabold text-emerald-600 mt-1">
                {historySummary.presentCount}
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-[11px] font-semibold text-slate-500 uppercase">Late Days</div>
              <div className="text-xl font-extrabold text-amber-600 mt-1">
                {historySummary.lateCount}
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-[11px] font-semibold text-slate-500 uppercase">Half Days</div>
              <div className="text-xl font-extrabold text-indigo-600 mt-1">
                {historySummary.halfDayCount}
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-[11px] font-semibold text-slate-500 uppercase">Absent Days</div>
              <div className="text-xl font-extrabold text-rose-600 mt-1">
                {historySummary.absentCount}
              </div>
            </Card>
          </div>

          {/* Filters */}
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <label className="sr-only">Month</label>
              <input
                type="month"
                value={monthFilter}
                onChange={(e) => {
                  setMonthFilter(e.target.value);
                  setHistoryPage(1);
                }}
                className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as AttendanceStatus | 'ALL');
                setHistoryPage(1);
              }}
              className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
            >
              <option value="ALL">All Statuses</option>
              <option value="PRESENT">Present</option>
              <option value="LATE">Late</option>
              <option value="HALF_DAY">Half Day</option>
              <option value="ABSENT">Absent</option>
            </select>

            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={incompleteOnly}
                onChange={(e) => {
                  setIncompleteOnly(e.target.checked);
                  setHistoryPage(1);
                }}
                className="rounded border-slate-300 text-primary focus:ring-primary"
              />
              Incomplete records only
            </label>
          </div>

          {isLoadingHistory ? (
            <div className="flex items-center justify-center p-12 text-slate-500 gap-2">
              <Spinner size="md" />
              <span className="text-xs">Loading attendance history...</span>
            </div>
          ) : historyError ? (
            <div className="p-6 bg-red-50 border border-red-200 rounded-xl flex items-center justify-between text-xs text-red-700">
              <span>{historyError}</span>
              <Button size="sm" variant="outline" onClick={loadHistory}>
                Retry
              </Button>
            </div>
          ) : historyRecords.length === 0 ? (
            <EmptyState
              icon={<Calendar className="w-6 h-6" />}
              title="No attendance records found"
              description="No records match the selected month and filter criteria."
            />
          ) : (
            <div className="bg-white border border-slate-200/90 rounded-2xl shadow-card overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4">Check In</th>
                      <th className="py-3 px-4">Check Out</th>
                      <th className="py-3 px-4">Hours</th>
                      <th className="py-3 px-4">Status &amp; Flags</th>
                      <th className="py-3 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {historyRecords.map((rec) => (
                      <tr key={rec._id} className="hover:bg-slate-50/70">
                        <td className="py-3.5 px-4 font-semibold text-slate-900">
                          {rec.attendanceDate}
                        </td>
                        <td className="py-3.5 px-4 text-slate-600">
                          {formatTimeOnlyInTz(rec.checkInTime, rec.scheduleSnapshot.timezone)}
                        </td>
                        <td className="py-3.5 px-4 text-slate-600">
                          {formatTimeOnlyInTz(rec.checkOutTime, rec.scheduleSnapshot.timezone)}
                        </td>
                        <td className="py-3.5 px-4 font-semibold text-slate-800">
                          {rec.isIncomplete ? '—' : rec.workingHoursFormatted}
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={getStatusBadgeVariant(rec.status)} size="sm" dot>
                              {ATTENDANCE_STATUS_LABELS[rec.status]}
                            </Badge>
                            {rec.isLate && rec.status !== 'LATE' && (
                              <Badge variant="warning" size="sm">
                                Late
                              </Badge>
                            )}
                            {rec.isIncomplete && (
                              <Badge variant="warning" size="sm">
                                Incomplete
                              </Badge>
                            )}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openCorrectionModalForRecord(rec)}
                            leftIcon={<FileEdit className="w-3.5 h-3.5" />}
                            className="text-xs h-8"
                          >
                            Correct
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="px-4 py-3 border-t border-slate-100 bg-slate-50/50 flex items-center justify-between text-xs text-slate-500">
                <span>
                  Page {historyPagination.page} of {historyPagination.totalPages} ({historyPagination.total} records)
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={historyPagination.page <= 1}
                    onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                    leftIcon={<ChevronLeft className="w-3.5 h-3.5" />}
                  >
                    Prev
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={historyPagination.page >= historyPagination.totalPages}
                    onClick={() => setHistoryPage((p) => p + 1)}
                    rightIcon={<ChevronRight className="w-3.5 h-3.5" />}
                  >
                    Next
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: CORRECTION REQUESTS */}
      {activeTab === 'corrections' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <select
              value={corrStatusFilter}
              onChange={(e) => {
                setCorrStatusFilter(e.target.value as CorrectionRequestStatus | 'ALL');
                setCorrPage(1);
              }}
              className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
            >
              <option value="ALL">All Statuses</option>
              <option value="PENDING">Pending</option>
              <option value="APPROVED">Approved</option>
              <option value="REJECTED">Rejected</option>
            </select>

            <Button
              variant="primary"
              size="sm"
              onClick={() => openCorrectionModalForRecord(todayRecord, todayState?.todayDate)}
              leftIcon={<FileEdit className="w-3.5 h-3.5" />}
            >
              New Request
            </Button>
          </div>

          {isLoadingCorrections ? (
            <div className="flex items-center justify-center p-12 text-slate-500 gap-2">
              <Spinner size="md" />
              <span className="text-xs">Loading correction requests...</span>
            </div>
          ) : corrections.length === 0 ? (
            <EmptyState
              icon={<FileEdit className="w-6 h-6" />}
              title="No correction requests"
              description="Submit a correction request if you missed a check-in, missed a check-out, or need timestamp adjustments."
              actionLabel="Submit Request"
              onAction={() => openCorrectionModalForRecord(todayRecord, todayState?.todayDate)}
            />
          ) : (
            <div className="space-y-3">
              {corrections.map((req) => (
                <Card key={req._id} className="p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-slate-900">{req.attendanceDate}</span>
                      <Badge variant="neutral" size="sm">
                        {CORRECTION_TYPE_LABELS[req.requestType]}
                      </Badge>
                      <Badge variant={getCorrectionBadgeVariant(req.status)} size="sm" dot>
                        {req.status}
                      </Badge>
                    </div>
                    <p className="text-xs text-slate-700">{req.reason}</p>
                    <div className="text-[11px] text-slate-500 flex flex-wrap gap-3">
                      {req.requestedCheckInTime && (
                        <span>Requested In: {formatTimeOnlyInTz(req.requestedCheckInTime, tz)}</span>
                      )}
                      {req.requestedCheckOutTime && (
                        <span>Requested Out: {formatTimeOnlyInTz(req.requestedCheckOutTime, tz)}</span>
                      )}
                    </div>
                    {req.reviewRemarks && (
                      <p className="text-[11px] text-slate-500 italic">
                        Reviewer Remarks: {req.reviewRemarks}
                      </p>
                    )}
                  </div>
                  <div className="text-right text-[11px] text-slate-400 shrink-0">
                    <div>Submitted {formatDateTimeInTz(req.createdAt, tz)}</div>
                    {req.reviewer && (
                      <div className="text-slate-600 mt-0.5">
                        Reviewed by {req.reviewer.fullName}
                      </div>
                    )}
                  </div>
                </Card>
              ))}

              <div className="flex items-center justify-between text-xs text-slate-500 pt-2">
                <span>
                  Page {corrPagination.page} of {corrPagination.totalPages}
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={corrPagination.page <= 1}
                    onClick={() => setCorrPage((p) => Math.max(1, p - 1))}
                  >
                    Prev
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={corrPagination.page >= corrPagination.totalPages}
                    onClick={() => setCorrPage((p) => p + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Submit Correction Modal */}
      <Modal
        isOpen={isCorrectionOpen}
        onClose={() => setIsCorrectionOpen(false)}
        title="Submit Attendance Correction Request"
        description={`Times are interpreted in company timezone (${tz}).`}
      >
        <form onSubmit={handleSubmitCorrection} className="space-y-4">
          {corrError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
              <span>{corrError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Attendance Date
              </label>
              <input
                type="date"
                value={corrDate}
                max={todayState?.todayDate}
                onChange={(e) => setCorrDate(e.target.value)}
                required
                className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg text-slate-800"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Request Type
              </label>
              <select
                value={corrType}
                onChange={(e) => setCorrType(e.target.value as CorrectionRequestType)}
                className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg text-slate-800 bg-white"
              >
                <option value="MISSED_CHECK_IN">Missed Check-In</option>
                <option value="MISSED_CHECK_OUT">Missed Check-Out</option>
                <option value="WRONG_TIMESTAMPS">Incorrect Timestamps</option>
                <option value="MISSING_RECORD">Missing Record</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Requested Check-In Time (HH:mm)
              </label>
              <input
                type="time"
                value={corrCheckIn}
                onChange={(e) => setCorrCheckIn(e.target.value)}
                className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg text-slate-800"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Requested Check-Out Time (HH:mm)
              </label>
              <input
                type="time"
                value={corrCheckOut}
                onChange={(e) => setCorrCheckOut(e.target.value)}
                className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg text-slate-800"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Reason for Correction
            </label>
            <textarea
              value={corrReason}
              onChange={(e) => setCorrReason(e.target.value)}
              rows={3}
              minLength={5}
              maxLength={500}
              required
              placeholder="Explain why the correction is needed..."
              className="w-full p-3 text-xs border border-slate-200 rounded-lg text-slate-800 resize-none"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setIsCorrectionOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" isLoading={isSubmittingCorr}>
              Submit Request
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
