import React, { useState, useEffect, useCallback } from 'react';
import {
  Clock,
  RefreshCw,
  AlertCircle,
  Search,
  Edit3,
  Plus,
  Download,
  FileSpreadsheet,
  Settings,
  CalendarDays,
  CheckCircle2,
  XCircle,
  Play,
  Trash2,
  ChevronLeft,
  ChevronRight,
  BarChart3,
  FileEdit,
  LayoutDashboard,
} from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { Spinner } from '../components/ui/Spinner';
import { EmptyState } from '../components/ui/EmptyState';
import { ApiClientError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { employeeApi } from '../lib/employeeApi';
import {
  attendanceApi,
  formatDateTimeInTz,
  formatTimeOnlyInTz,
  getLocalDateStringInTz,
  toHHmmInTz,
} from '../lib/attendanceApi';
import { EmployeeRecord } from '../types/employee';
import {
  ATTENDANCE_STATUS_LABELS,
  AttendanceCorrectionRequest,
  AttendancePagination,
  AttendanceRecord,
  AttendanceReportResponse,
  AttendanceSettings,
  AttendanceStatus,
  AttendanceSummaryStats,
  CORRECTION_TYPE_LABELS,
  CompanyHoliday,
  CorrectionRequestStatus,
  WEEKDAY_NAMES,
} from '../types/attendance';

export type AdminAttendanceTab =
  | 'overview'
  | 'records'
  | 'corrections'
  | 'reports'
  | 'settings'
  | 'holidays';

export interface AttendanceAdminPageProps {
  initialTab?: AdminAttendanceTab;
  onTabChange?: (tab: AdminAttendanceTab) => void;
  onTriggerToast: (
    type: 'success' | 'error' | 'warning' | 'info',
    title: string,
    message?: string
  ) => void;
}

const getStatusVariant = (status: AttendanceStatus) => {
  if (status === 'PRESENT') return 'success' as const;
  if (status === 'LATE') return 'warning' as const;
  if (status === 'HALF_DAY') return 'primary' as const;
  return 'error' as const;
};

export const AttendanceAdminPage: React.FC<AttendanceAdminPageProps> = ({
  initialTab = 'overview',
  onTabChange,
  onTriggerToast,
}) => {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState<AdminAttendanceTab>(initialTab);
  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const switchTab = (tab: AdminAttendanceTab) => {
    setActiveTab(tab);
    onTabChange?.(tab);
  };

  const todayIso = getLocalDateStringInTz();
  const currentMonthIso = todayIso.slice(0, 7);

  // Shared employee directory & settings reference
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [settings, setSettings] = useState<AttendanceSettings | null>(null);

  // Overview state
  const [overviewSummary, setOverviewSummary] = useState<AttendanceSummaryStats | null>(null);
  const [incompleteRecords, setIncompleteRecords] = useState<AttendanceRecord[]>([]);
  const [pendingCorrCount, setPendingCorrCount] = useState(0);
  const [isLoadingOverview, setIsLoadingOverview] = useState(true);
  const [reconcileDate, setReconcileDate] = useState(todayIso);
  const [isReconciling, setIsReconciling] = useState(false);

  // Records state
  const [recDateMode, setRecDateMode] = useState<'DAILY' | 'MONTHLY' | 'RANGE'>('DAILY');
  const [recDate, setRecDate] = useState(todayIso);
  const [recMonth, setRecMonth] = useState(currentMonthIso);
  const [recStartDate, setRecStartDate] = useState(`${currentMonthIso}-01`);
  const [recEndDate, setRecEndDate] = useState(todayIso);
  const [recEmployeeId, setRecEmployeeId] = useState('');
  const [recStatus, setRecStatus] = useState<AttendanceStatus | 'ALL'>('ALL');
  const [recIncompleteOnly, setRecIncompleteOnly] = useState(false);
  const [recSearch, setRecSearch] = useState('');
  const [recPage, setRecPage] = useState(1);
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [recPagination, setRecPagination] = useState<AttendancePagination>({
    page: 1,
    limit: 20,
    total: 0,
    totalPages: 1,
  });
  const [recSummary, setRecSummary] = useState<AttendanceSummaryStats | null>(null);
  const [isLoadingRecords, setIsLoadingRecords] = useState(false);

  // Manual Create/Edit modals
  const [editingRecord, setEditingRecord] = useState<AttendanceRecord | null>(null);
  const [editCheckIn, setEditCheckIn] = useState('');
  const [editCheckOut, setEditCheckOut] = useState('');
  const [editStatus, setEditStatus] = useState<AttendanceStatus | 'AUTO'>('AUTO');
  const [editRemarks, setEditRemarks] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const [isCreateManualOpen, setIsCreateManualOpen] = useState(false);
  const [createEmpId, setCreateEmpId] = useState('');
  const [createDate, setCreateDate] = useState(todayIso);
  const [createCheckIn, setCreateCheckIn] = useState('09:30');
  const [createCheckOut, setCreateCheckOut] = useState('18:30');
  const [createStatus, setCreateStatus] = useState<AttendanceStatus | 'AUTO'>('AUTO');
  const [createRemarks, setCreateRemarks] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [isSavingCreate, setIsSavingCreate] = useState(false);

  // Corrections state
  const [corrList, setCorrList] = useState<AttendanceCorrectionRequest[]>([]);
  const [corrFilterStatus, setCorrFilterStatus] = useState<CorrectionRequestStatus | 'ALL'>(
    'PENDING'
  );
  const [corrPage, setCorrPage] = useState(1);
  const [corrPagination, setCorrPagination] = useState<AttendancePagination>({
    page: 1,
    limit: 20,
    total: 0,
    totalPages: 1,
  });
  const [isLoadingCorr, setIsLoadingCorr] = useState(false);
  const [reviewTarget, setReviewTarget] = useState<{
    req: AttendanceCorrectionRequest;
    decision: 'APPROVED' | 'REJECTED';
  } | null>(null);
  const [reviewRemarks, setReviewRemarks] = useState('');
  const [isReviewing, setIsReviewing] = useState(false);

  // Reports state
  const [repType, setRepType] = useState<'DAILY' | 'MONTHLY' | 'EMPLOYEE'>('MONTHLY');
  const [repDate, setRepDate] = useState(todayIso);
  const [repMonth, setRepMonth] = useState(currentMonthIso);
  const [repStartDate, setRepStartDate] = useState(`${currentMonthIso}-01`);
  const [repEndDate, setRepEndDate] = useState(todayIso);
  const [repEmployeeId, setRepEmployeeId] = useState('');
  const [repStatus, setRepStatus] = useState<AttendanceStatus | 'ALL'>('ALL');
  const [repSearch, setRepSearch] = useState('');
  const [reportData, setReportData] = useState<AttendanceReportResponse | null>(null);
  const [isLoadingReport, setIsLoadingReport] = useState(false);
  const [isExporting, setIsExporting] = useState<'csv' | 'xlsx' | null>(null);

  // Settings form state
  const [officeStart, setOfficeStart] = useState('09:30');
  const [officeEnd, setOfficeEnd] = useState('18:30');
  const [timezoneInput, setTimezoneInput] = useState('Asia/Kolkata');
  const [workingDays, setWorkingDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [isSavingSettings, setIsSavingSettings] = useState(false);

  // Holidays state
  const [holidays, setHolidays] = useState<CompanyHoliday[]>([]);
  const [isLoadingHolidays, setIsLoadingHolidays] = useState(false);
  const [holidayModalMode, setHolidayModalMode] = useState<'create' | CompanyHoliday | null>(null);
  const [holDate, setHolDate] = useState('');
  const [holName, setHolName] = useState('');
  const [holDesc, setHolDesc] = useState('');
  const [holError, setHolError] = useState<string | null>(null);
  const [isSavingHoliday, setIsSavingHoliday] = useState(false);
  const [deleteHolidayTarget, setDeleteHolidayTarget] = useState<CompanyHoliday | null>(null);
  const [isDeletingHoliday, setIsDeletingHoliday] = useState(false);

  const loadBaseData = useCallback(async () => {
    try {
      const [emps, cfg] = await Promise.all([
        employeeApi.getAllDirectoryEntries(),
        attendanceApi.getSettings(),
      ]);
      setEmployees(emps);
      setSettings(cfg);
      setOfficeStart(cfg.officeStartTime);
      setOfficeEnd(cfg.officeEndTime);
      setTimezoneInput(cfg.timezone);
      setWorkingDays(cfg.workingDays);
    } catch {
      // ignore initial dropdown failure
    }
  }, []);

  const loadOverview = useCallback(async () => {
    setIsLoadingOverview(true);
    try {
      const [daily, incomp, pending] = await Promise.all([
        attendanceApi.listAttendance({ date: todayIso, limit: 100 }),
        attendanceApi.listAttendance({ incompleteOnly: true, limit: 10 }),
        attendanceApi.listAllCorrections({ status: 'PENDING', limit: 1 }),
      ]);
      setOverviewSummary(daily.summary);
      setIncompleteRecords(incomp.records);
      setPendingCorrCount(pending.pagination.total);
    } catch (err) {
      onTriggerToast(
        'error',
        'Dashboard Load Failed',
        err instanceof Error ? err.message : 'Unable to fetch attendance overview'
      );
    } finally {
      setIsLoadingOverview(false);
    }
  }, [todayIso, onTriggerToast]);

  const loadRecords = useCallback(async () => {
    setIsLoadingRecords(true);
    try {
      const data = await attendanceApi.listAttendance({
        date: recDateMode === 'DAILY' ? recDate : undefined,
        month: recDateMode === 'MONTHLY' ? recMonth : undefined,
        startDate: recDateMode === 'RANGE' ? recStartDate : undefined,
        endDate: recDateMode === 'RANGE' ? recEndDate : undefined,
        employeeId: recEmployeeId || undefined,
        status: recStatus !== 'ALL' ? recStatus : undefined,
        incompleteOnly: recIncompleteOnly || undefined,
        search: recSearch.trim() || undefined,
        page: recPage,
        limit: 20,
      });
      setRecords(data.records);
      setRecPagination(data.pagination);
      setRecSummary(data.summary);
    } catch (err) {
      onTriggerToast(
        'error',
        'Attendance Load Failed',
        err instanceof Error ? err.message : 'Unable to fetch records'
      );
    } finally {
      setIsLoadingRecords(false);
    }
  }, [
    recDateMode,
    recDate,
    recMonth,
    recStartDate,
    recEndDate,
    recEmployeeId,
    recStatus,
    recIncompleteOnly,
    recSearch,
    recPage,
    onTriggerToast,
  ]);

  const loadCorrections = useCallback(async () => {
    setIsLoadingCorr(true);
    try {
      const data = await attendanceApi.listAllCorrections({
        status: corrFilterStatus !== 'ALL' ? corrFilterStatus : undefined,
        page: corrPage,
        limit: 20,
      });
      setCorrList(data.correctionRequests);
      setCorrPagination(data.pagination);
    } catch (err) {
      onTriggerToast(
        'error',
        'Corrections Unavailable',
        err instanceof Error ? err.message : 'Failed to load correction requests'
      );
    } finally {
      setIsLoadingCorr(false);
    }
  }, [corrFilterStatus, corrPage, onTriggerToast]);

  const loadReport = useCallback(async () => {
    setIsLoadingReport(true);
    try {
      const data = await attendanceApi.getReport({
        reportType: repType,
        date: repType === 'DAILY' ? repDate : undefined,
        month: repType === 'MONTHLY' ? repMonth : undefined,
        startDate: repType === 'EMPLOYEE' ? repStartDate : undefined,
        endDate: repType === 'EMPLOYEE' ? repEndDate : undefined,
        employeeId: repEmployeeId || undefined,
        status: repStatus !== 'ALL' ? repStatus : undefined,
        search: repSearch.trim() || undefined,
        limit: 50,
      });
      setReportData(data);
    } catch (err) {
      onTriggerToast(
        'error',
        'Report Failed',
        err instanceof Error ? err.message : 'Failed to generate report'
      );
    } finally {
      setIsLoadingReport(false);
    }
  }, [repType, repDate, repMonth, repStartDate, repEndDate, repEmployeeId, repStatus, repSearch, onTriggerToast]);

  const loadHolidays = useCallback(async () => {
    setIsLoadingHolidays(true);
    try {
      const list = await attendanceApi.listHolidays();
      setHolidays(list);
    } catch (err) {
      onTriggerToast(
        'error',
        'Holidays Unavailable',
        err instanceof Error ? err.message : 'Failed to load holidays'
      );
    } finally {
      setIsLoadingHolidays(false);
    }
  }, [onTriggerToast]);

  useEffect(() => {
    loadBaseData();
  }, [loadBaseData]);

  useEffect(() => {
    if (activeTab === 'overview') loadOverview();
    if (activeTab === 'records') loadRecords();
    if (activeTab === 'corrections') loadCorrections();
    if (activeTab === 'reports') loadReport();
    if (activeTab === 'holidays') loadHolidays();
  }, [activeTab, loadOverview, loadRecords, loadCorrections, loadReport, loadHolidays]);

  const tz = settings?.timezone || 'Asia/Kolkata';

  const handleReconcileAbsent = async () => {
    setIsReconciling(true);
    try {
      const res = await attendanceApi.reconcileAbsent(reconcileDate || undefined);
      if (res.skippedReason) {
        onTriggerToast(
          'info',
          'Reconciliation Skipped',
          `Date ${res.date}: ${res.skippedReason.replace(/_/g, ' ').toLowerCase()}${
            res.holidayName ? ` (${res.holidayName})` : ''
          }.`
        );
      } else {
        onTriggerToast(
          'success',
          'Auto-Absent Reconciled',
          `${res.date}: marked ${res.markedCount} absent (${res.skippedExistingCount} already recorded).`
        );
      }
      await loadOverview();
    } catch (err) {
      onTriggerToast(
        'error',
        'Reconciliation Blocked',
        err instanceof ApiClientError ? err.message : 'Failed to reconcile absent attendance'
      );
    } finally {
      setIsReconciling(false);
    }
  };

  const openEditRecord = (rec: AttendanceRecord) => {
    const recTz = rec.scheduleSnapshot?.timezone || tz;
    setEditingRecord(rec);
    setEditCheckIn(rec.checkInTime ? toHHmmInTz(rec.checkInTime, recTz) : '');
    setEditCheckOut(rec.checkOutTime ? toHHmmInTz(rec.checkOutTime, recTz) : '');
    setEditStatus('AUTO');
    setEditRemarks(rec.manualRemarks || '');
    setEditError(null);
  };

  const handleSaveEditRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRecord) return;
    setIsSavingEdit(true);
    setEditError(null);
    try {
      await attendanceApi.updateManualAttendance(editingRecord._id, {
        checkInTime: editCheckIn || null,
        checkOutTime: editCheckOut || null,
        ...(editStatus !== 'AUTO' ? { status: editStatus } : {}),
        manualRemarks: editRemarks.trim() || undefined,
      });
      onTriggerToast('success', 'Attendance Updated', 'Manual correction saved and audited.');
      setEditingRecord(null);
      await loadRecords();
      if (activeTab === 'overview') await loadOverview();
    } catch (err) {
      setEditError(err instanceof ApiClientError ? err.message : 'Failed to save manual edit');
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleCreateManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createEmpId) {
      setCreateError('Please select an employee.');
      return;
    }
    setIsSavingCreate(true);
    setCreateError(null);
    try {
      await attendanceApi.createManualAttendance({
        employeeId: createEmpId,
        attendanceDate: createDate,
        checkInTime: createCheckIn || null,
        checkOutTime: createCheckOut || null,
        ...(createStatus !== 'AUTO' ? { status: createStatus } : {}),
        manualRemarks: createRemarks.trim() || undefined,
      });
      onTriggerToast('success', 'Record Created', `Created attendance entry for ${createDate}.`);
      setIsCreateManualOpen(false);
      await loadRecords();
    } catch (err) {
      setCreateError(err instanceof ApiClientError ? err.message : 'Failed to create record');
    } finally {
      setIsSavingCreate(false);
    }
  };

  const handleConfirmReview = async () => {
    if (!reviewTarget) return;
    setIsReviewing(true);
    try {
      await attendanceApi.reviewCorrection(reviewTarget.req._id, {
        decision: reviewTarget.decision,
        reviewRemarks: reviewRemarks.trim() || undefined,
      });
      onTriggerToast(
        'success',
        reviewTarget.decision === 'APPROVED' ? 'Correction Approved' : 'Correction Rejected',
        `Request for ${reviewTarget.req.attendanceDate} processed cleanly.`
      );
      setReviewTarget(null);
      setReviewRemarks('');
      await loadCorrections();
    } catch (err) {
      onTriggerToast(
        'error',
        'Review Failed',
        err instanceof ApiClientError ? err.message : 'Could not complete review'
      );
    } finally {
      setIsReviewing(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsError(null);
    if (workingDays.length === 0) {
      setSettingsError('Select at least one working day.');
      return;
    }
    setIsSavingSettings(true);
    try {
      const updated = await attendanceApi.updateSettings({
        officeStartTime: officeStart,
        officeEndTime: officeEnd,
        workingDays,
        timezone: timezoneInput.trim() || 'Asia/Kolkata',
      });
      setSettings(updated);
      onTriggerToast(
        'success',
        'Attendance Settings Updated',
        'Changes apply prospectively without altering historical snapshots.'
      );
    } catch (err) {
      setSettingsError(err instanceof ApiClientError ? err.message : 'Failed to update settings');
    } finally {
      setIsSavingSettings(false);
    }
  };

  const handleSaveHoliday = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!holidayModalMode) return;
    setHolError(null);
    setIsSavingHoliday(true);
    try {
      if (holidayModalMode === 'create') {
        await attendanceApi.createHoliday({
          date: holDate,
          name: holName.trim(),
          description: holDesc.trim(),
        });
        onTriggerToast('success', 'Holiday Added', `${holName} (${holDate}) added.`);
      } else {
        await attendanceApi.updateHoliday(holidayModalMode._id, {
          date: holDate,
          name: holName.trim(),
          description: holDesc.trim(),
        });
        onTriggerToast('success', 'Holiday Updated', `${holName} (${holDate}) updated.`);
      }
      setHolidayModalMode(null);
      await loadHolidays();
    } catch (err) {
      setHolError(err instanceof ApiClientError ? err.message : 'Failed to save holiday');
    } finally {
      setIsSavingHoliday(false);
    }
  };

  const handleDeleteHoliday = async () => {
    if (!deleteHolidayTarget) return;
    setIsDeletingHoliday(true);
    try {
      await attendanceApi.deleteHoliday(deleteHolidayTarget._id);
      onTriggerToast('success', 'Holiday Removed', `${deleteHolidayTarget.name} removed.`);
      setDeleteHolidayTarget(null);
      await loadHolidays();
    } catch (err) {
      onTriggerToast(
        'error',
        'Delete Failed',
        err instanceof ApiClientError ? err.message : 'Could not delete holiday'
      );
    } finally {
      setIsDeletingHoliday(false);
    }
  };

  const handleExport = async (format: 'csv' | 'xlsx') => {
    setIsExporting(format);
    try {
      const filename = await attendanceApi.downloadReportExport({
        format,
        date: repType === 'DAILY' ? repDate : undefined,
        month: repType === 'MONTHLY' ? repMonth : undefined,
        startDate: repType === 'EMPLOYEE' ? repStartDate : undefined,
        endDate: repType === 'EMPLOYEE' ? repEndDate : undefined,
        employeeId: repEmployeeId || undefined,
        status: repStatus !== 'ALL' ? repStatus : undefined,
        search: repSearch.trim() || undefined,
      });
      onTriggerToast('success', 'Export Downloaded', `Downloaded ${filename}`);
    } catch (err) {
      onTriggerToast(
        'error',
        'Export Failed',
        err instanceof ApiClientError ? err.message : 'Failed to export report'
      );
    } finally {
      setIsExporting(null);
    }
  };

  const nonAdminEmployees = employees.filter((e) => e.user.globalRole !== 'ADMIN');

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-card flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Clock className="w-5 h-5 text-primary" />
            Attendance Management &amp; Reporting
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Monitor organization attendance, review correction requests, adjust timings, configure holidays, and export reports.
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (activeTab === 'overview') loadOverview();
            if (activeTab === 'records') loadRecords();
            if (activeTab === 'corrections') loadCorrections();
            if (activeTab === 'reports') loadReport();
            if (activeTab === 'settings') loadBaseData();
            if (activeTab === 'holidays') loadHolidays();
          }}
          leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
        >
          Refresh
        </Button>
      </div>

      {/* Section Navigation Tabs */}
      <div className="flex items-center gap-1 border-b border-slate-200 overflow-x-auto">
        {(
          [
            { id: 'overview', label: 'Dashboard', icon: LayoutDashboard },
            { id: 'records', label: 'Attendance Records', icon: Clock },
            { id: 'corrections', label: 'Correction Requests', icon: FileEdit },
            { id: 'reports', label: 'Reports & Exports', icon: BarChart3 },
            { id: 'settings', label: 'Settings', icon: Settings },
            { id: 'holidays', label: 'Company Holidays', icon: CalendarDays },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => switchTab(t.id)}
              className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
                activeTab === t.id
                  ? 'border-primary text-primary'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* 1. OVERVIEW DASHBOARD */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          {isLoadingOverview ? (
            <div className="flex items-center justify-center p-16 text-slate-500 gap-2">
              <Spinner size="md" />
              <span className="text-xs">Loading attendance dashboard...</span>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
                <Card className="p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Today Records</div>
                  <div className="text-2xl font-extrabold text-slate-900 mt-1">
                    {overviewSummary?.totalRecords ?? 0}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Present</div>
                  <div className="text-2xl font-extrabold text-emerald-600 mt-1">
                    {overviewSummary?.presentCount ?? 0}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Late</div>
                  <div className="text-2xl font-extrabold text-amber-600 mt-1">
                    {overviewSummary?.lateCount ?? 0}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Half Day</div>
                  <div className="text-2xl font-extrabold text-indigo-600 mt-1">
                    {overviewSummary?.halfDayCount ?? 0}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Absent</div>
                  <div className="text-2xl font-extrabold text-rose-600 mt-1">
                    {overviewSummary?.absentCount ?? 0}
                  </div>
                </Card>
                <Card
                  className="p-4 cursor-pointer hover:border-primary/40"
                  onClick={() => switchTab('corrections')}
                >
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Pending Requests</div>
                  <div className="text-2xl font-extrabold text-primary mt-1">
                    {pendingCorrCount}
                  </div>
                </Card>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Incomplete Records Watchlist */}
                <Card className="p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold text-slate-900">
                      Incomplete Records ({incompleteRecords.length})
                    </h2>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setRecIncompleteOnly(true);
                        switchTab('records');
                      }}
                    >
                      View All
                    </Button>
                  </div>
                  {incompleteRecords.length === 0 ? (
                    <p className="text-xs text-slate-400">
                      No incomplete check-in records awaiting check-out.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 text-xs">
                      {incompleteRecords.slice(0, 6).map((rec) => (
                        <div key={rec._id} className="py-2.5 flex items-center justify-between gap-3">
                          <div>
                            <div className="font-semibold text-slate-800">
                              {rec.employee?.fullName || 'Employee'}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {rec.attendanceDate} &bull; Checked in{' '}
                              {formatTimeOnlyInTz(rec.checkInTime, rec.scheduleSnapshot.timezone)}
                            </div>
                          </div>
                          <Button size="sm" variant="outline" onClick={() => openEditRecord(rec)}>
                            Fix
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>

                {/* Auto-Absent Safe Reconciliation */}
                <Card className="p-6 space-y-4">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      Absent Reconciliation &amp; Schedule Summary
                    </h2>
                    <p className="text-xs text-slate-500 mt-1">
                      Safely run or reconcile missed automatic absent marking for a past working day (or today after closing time). Skips weekly offs, holidays, and existing records idempotently.
                    </p>
                  </div>

                  {settings && (
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 text-xs space-y-1">
                      <div>
                        <span className="text-slate-500">Schedule:</span>{' '}
                        <span className="font-semibold text-slate-800">
                          {settings.officeStartTime} – {settings.officeEndTime} ({settings.timezone})
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">Working Days:</span>{' '}
                        <span className="font-semibold text-slate-800">
                          {settings.workingDays.map((d) => WEEKDAY_NAMES[d]).join(', ')}
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3">
                    <input
                      type="date"
                      value={reconcileDate}
                      max={todayIso}
                      onChange={(e) => setReconcileDate(e.target.value)}
                      className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-800"
                    />
                    <Button
                      variant="primary"
                      size="sm"
                      isLoading={isReconciling}
                      onClick={handleReconcileAbsent}
                      leftIcon={<Play className="w-3.5 h-3.5" />}
                    >
                      Reconcile Absent Marks
                    </Button>
                  </div>
                </Card>
              </div>
            </>
          )}
        </div>
      )}

      {/* 2. ATTENDANCE RECORDS */}
      {activeTab === 'records' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
                {(['DAILY', 'MONTHLY', 'RANGE'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      setRecDateMode(mode);
                      setRecPage(1);
                    }}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                      recDateMode === mode ? 'bg-primary text-white' : 'text-slate-600'
                    }`}
                  >
                    {mode === 'DAILY' ? 'Daily' : mode === 'MONTHLY' ? 'Monthly' : 'Range'}
                  </button>
                ))}
              </div>

              {recDateMode === 'DAILY' && (
                <input
                  type="date"
                  value={recDate}
                  onChange={(e) => {
                    setRecDate(e.target.value);
                    setRecPage(1);
                  }}
                  className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg"
                />
              )}
              {recDateMode === 'MONTHLY' && (
                <input
                  type="month"
                  value={recMonth}
                  onChange={(e) => {
                    setRecMonth(e.target.value);
                    setRecPage(1);
                  }}
                  className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg"
                />
              )}
              {recDateMode === 'RANGE' && (
                <div className="flex items-center gap-1.5">
                  <input
                    type="date"
                    value={recStartDate}
                    onChange={(e) => {
                      setRecStartDate(e.target.value);
                      setRecPage(1);
                    }}
                    className="h-9.5 px-2.5 text-xs bg-white border border-slate-200 rounded-lg"
                  />
                  <span className="text-xs text-slate-400">to</span>
                  <input
                    type="date"
                    value={recEndDate}
                    onChange={(e) => {
                      setRecEndDate(e.target.value);
                      setRecPage(1);
                    }}
                    className="h-9.5 px-2.5 text-xs bg-white border border-slate-200 rounded-lg"
                  />
                </div>
              )}
            </div>

            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setCreateEmpId(nonAdminEmployees[0]?.user._id || '');
                setCreateDate(todayIso);
                setCreateCheckIn(settings?.officeStartTime || '09:30');
                setCreateCheckOut(settings?.officeEndTime || '18:30');
                setCreateStatus('AUTO');
                setCreateRemarks('');
                setCreateError(null);
                setIsCreateManualOpen(true);
              }}
              leftIcon={<Plus className="w-3.5 h-3.5" />}
            >
              Add Manual Record
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={recSearch}
                onChange={(e) => {
                  setRecSearch(e.target.value);
                  setRecPage(1);
                }}
                placeholder="Search employee by name, email, or code..."
                className="w-full h-9.5 pl-9 pr-3 text-xs bg-white border border-slate-200 rounded-lg"
              />
            </div>

            <select
              value={recEmployeeId}
              onChange={(e) => {
                setRecEmployeeId(e.target.value);
                setRecPage(1);
              }}
              className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg max-w-[200px]"
            >
              <option value="">All Employees</option>
              {nonAdminEmployees.map((emp) => (
                <option key={emp.user._id} value={emp.user._id}>
                  {emp.user.fullName}
                </option>
              ))}
            </select>

            <select
              value={recStatus}
              onChange={(e) => {
                setRecStatus(e.target.value as AttendanceStatus | 'ALL');
                setRecPage(1);
              }}
              className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg"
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
                checked={recIncompleteOnly}
                onChange={(e) => {
                  setRecIncompleteOnly(e.target.checked);
                  setRecPage(1);
                }}
                className="rounded border-slate-300 text-primary"
              />
              Incomplete Only
            </label>
          </div>

          {recSummary && (
            <div className="text-xs text-slate-600 flex flex-wrap gap-4 bg-white px-4 py-2.5 rounded-xl border border-slate-200">
              <span>
                Total: <strong>{recSummary.totalRecords}</strong>
              </span>
              <span>
                Present: <strong className="text-emerald-700">{recSummary.presentCount}</strong>
              </span>
              <span>
                Late: <strong className="text-amber-700">{recSummary.lateCount}</strong>
              </span>
              <span>
                Half Day: <strong className="text-indigo-700">{recSummary.halfDayCount}</strong>
              </span>
              <span>
                Absent: <strong className="text-rose-700">{recSummary.absentCount}</strong>
              </span>
              <span>
                Total Hours: <strong className="text-primary">{recSummary.totalWorkingFormatted}</strong>
              </span>
            </div>
          )}

          {isLoadingRecords ? (
            <div className="flex items-center justify-center p-16 text-slate-500 gap-2">
              <Spinner size="md" />
              <span className="text-xs">Loading attendance records...</span>
            </div>
          ) : records.length === 0 ? (
            <EmptyState
              icon={<Clock className="w-6 h-6" />}
              title="No attendance records found"
              description="Try adjusting your date window, status, or employee filter."
            />
          ) : (
            <div className="bg-white border border-slate-200/90 rounded-2xl shadow-card overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                      <th className="py-3 px-4">Employee</th>
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4">Check In</th>
                      <th className="py-3 px-4">Check Out</th>
                      <th className="py-3 px-4">Duration</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {records.map((rec) => (
                      <tr key={rec._id} className="hover:bg-slate-50/70">
                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-slate-900">
                            {rec.employee?.fullName || 'Employee'}
                            {rec.employee && !rec.employee.isActive && (
                              <span className="ml-1.5 text-[10px] px-1.5 py-0.5 bg-red-50 text-red-600 rounded">
                                Inactive
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {rec.employee?.employeeCode ? `${rec.employee.employeeCode} • ` : ''}
                            {rec.employee?.email}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 font-medium text-slate-800">{rec.attendanceDate}</td>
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
                          <div className="flex flex-wrap gap-1.5">
                            <Badge variant={getStatusVariant(rec.status)} size="sm" dot>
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
                            {rec.isManuallyCorrected && (
                              <Badge variant="neutral" size="sm">
                                Edited
                              </Badge>
                            )}
                          </div>
                          {rec.manualRemarks && (
                            <div className="text-[11px] text-slate-400 mt-1 truncate max-w-[200px]">
                              {rec.manualRemarks}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openEditRecord(rec)}
                            leftIcon={<Edit3 className="w-3.5 h-3.5" />}
                          >
                            Edit
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="px-4 py-3 border-t border-slate-100 bg-slate-50/50 flex items-center justify-between text-xs text-slate-500">
                <span>
                  Page {recPagination.page} of {recPagination.totalPages} ({recPagination.total} total)
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={recPagination.page <= 1}
                    onClick={() => setRecPage((p) => Math.max(1, p - 1))}
                    leftIcon={<ChevronLeft className="w-3.5 h-3.5" />}
                  >
                    Prev
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={recPagination.page >= recPagination.totalPages}
                    onClick={() => setRecPage((p) => p + 1)}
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

      {/* 3. CORRECTION REQUESTS */}
      {activeTab === 'corrections' && (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <select
              value={corrFilterStatus}
              onChange={(e) => {
                setCorrFilterStatus(e.target.value as CorrectionRequestStatus | 'ALL');
                setCorrPage(1);
              }}
              className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg"
            >
              <option value="PENDING">Pending Review</option>
              <option value="APPROVED">Approved</option>
              <option value="REJECTED">Rejected</option>
              <option value="ALL">All Requests</option>
            </select>
          </div>

          {isLoadingCorr ? (
            <div className="flex items-center justify-center p-16 text-slate-500 gap-2">
              <Spinner size="md" />
              <span className="text-xs">Loading correction requests...</span>
            </div>
          ) : corrList.length === 0 ? (
            <EmptyState
              icon={<FileEdit className="w-6 h-6" />}
              title="No correction requests found"
              description="No correction requests match the selected review filter."
            />
          ) : (
            <div className="space-y-3">
              {corrList.map((item) => (
                <Card key={item._id} className="p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-slate-900">
                        {item.employee?.fullName || 'Employee'}
                      </span>
                      {item.employee?.employeeCode && (
                        <span className="font-mono text-[11px] bg-slate-100 px-1.5 py-0.5 rounded text-slate-700">
                          {item.employee.employeeCode}
                        </span>
                      )}
                      <span className="text-xs font-semibold text-slate-700">
                        &bull; {item.attendanceDate}
                      </span>
                      <Badge variant="neutral" size="sm">
                        {CORRECTION_TYPE_LABELS[item.requestType]}
                      </Badge>
                      <Badge
                        variant={
                          item.status === 'APPROVED'
                            ? 'success'
                            : item.status === 'REJECTED'
                            ? 'error'
                            : 'warning'
                        }
                        size="sm"
                        dot
                      >
                        {item.status}
                      </Badge>
                    </div>
                    <p className="text-xs text-slate-700">{item.reason}</p>
                    <div className="text-[11px] text-slate-500 flex flex-wrap gap-4">
                      {item.requestedCheckInTime && (
                        <span>Requested In: {formatTimeOnlyInTz(item.requestedCheckInTime, tz)}</span>
                      )}
                      {item.requestedCheckOutTime && (
                        <span>Requested Out: {formatTimeOnlyInTz(item.requestedCheckOutTime, tz)}</span>
                      )}
                      <span>Submitted: {formatDateTimeInTz(item.createdAt, tz)}</span>
                    </div>
                    {item.reviewRemarks && (
                      <div className="text-[11px] text-slate-500 italic">
                        Remarks: {item.reviewRemarks}
                      </div>
                    )}
                  </div>

                  {item.status === 'PENDING' ? (
                    user?._id && item.employeeId === user._id ? (
                      <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 shrink-0">
                        Self-review disabled
                      </span>
                    ) : user?.globalRole === 'HR_MANAGER' && item.employee?.globalRole === 'ADMIN' ? (
                      <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200 shrink-0">
                        Requires Admin Review
                      </span>
                    ) : (
                      <div className="flex items-center gap-2 shrink-0">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setReviewTarget({ req: item, decision: 'REJECTED' });
                            setReviewRemarks('');
                          }}
                          leftIcon={<XCircle className="w-3.5 h-3.5 text-red-600" />}
                        >
                          Reject
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => {
                            setReviewTarget({ req: item, decision: 'APPROVED' });
                            setReviewRemarks('');
                          }}
                          leftIcon={<CheckCircle2 className="w-3.5 h-3.5" />}
                        >
                          Approve
                        </Button>
                      </div>
                    )
                  ) : (
                    item.reviewer && (
                      <div className="text-right text-[11px] text-slate-400 shrink-0">
                        <div>Reviewed by {item.reviewer.fullName}</div>
                        {item.reviewedAt && <div>{formatDateTimeInTz(item.reviewedAt, tz)}</div>}
                      </div>
                    )
                  )}
                </Card>
              ))}

              <div className="flex items-center justify-between text-xs text-slate-500 pt-2">
                <span>
                  Page {corrPagination.page} of {corrPagination.totalPages} ({corrPagination.total})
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

      {/* 4. REPORTS & EXPORTS */}
      {activeTab === 'reports' && (
        <div className="space-y-5">
          <Card className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    { id: 'DAILY', label: 'Daily Report' },
                    { id: 'MONTHLY', label: 'Monthly Report' },
                    { id: 'EMPLOYEE', label: 'Employee Range Report' },
                  ] as const
                ).map((rt) => (
                  <button
                    key={rt.id}
                    type="button"
                    onClick={() => setRepType(rt.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                      repType === rt.id
                        ? 'bg-primary text-white border-primary'
                        : 'bg-white text-slate-600 border-slate-200'
                    }`}
                  >
                    {rt.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  isLoading={isExporting === 'csv'}
                  onClick={() => handleExport('csv')}
                  leftIcon={<Download className="w-3.5 h-3.5" />}
                >
                  Export CSV
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  isLoading={isExporting === 'xlsx'}
                  onClick={() => handleExport('xlsx')}
                  leftIcon={<FileSpreadsheet className="w-3.5 h-3.5" />}
                >
                  Export Excel (.xlsx)
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {repType === 'DAILY' && (
                <input
                  type="date"
                  value={repDate}
                  onChange={(e) => setRepDate(e.target.value)}
                  className="h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
                />
              )}
              {repType === 'MONTHLY' && (
                <input
                  type="month"
                  value={repMonth}
                  onChange={(e) => setRepMonth(e.target.value)}
                  className="h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
                />
              )}
              {repType === 'EMPLOYEE' && (
                <>
                  <input
                    type="date"
                    value={repStartDate}
                    onChange={(e) => setRepStartDate(e.target.value)}
                    className="h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
                  />
                  <input
                    type="date"
                    value={repEndDate}
                    onChange={(e) => setRepEndDate(e.target.value)}
                    className="h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
                  />
                </>
              )}

              <select
                value={repEmployeeId}
                onChange={(e) => setRepEmployeeId(e.target.value)}
                className="h-9.5 px-3 text-xs border border-slate-200 rounded-lg bg-white"
              >
                <option value="">All Employees</option>
                {nonAdminEmployees.map((emp) => (
                  <option key={emp.user._id} value={emp.user._id}>
                    {emp.user.fullName}
                  </option>
                ))}
              </select>

              <select
                value={repStatus}
                onChange={(e) => setRepStatus(e.target.value as AttendanceStatus | 'ALL')}
                className="h-9.5 px-3 text-xs border border-slate-200 rounded-lg bg-white"
              >
                <option value="ALL">All Statuses</option>
                <option value="PRESENT">Present</option>
                <option value="LATE">Late</option>
                <option value="HALF_DAY">Half Day</option>
                <option value="ABSENT">Absent</option>
              </select>

              <input
                type="text"
                value={repSearch}
                onChange={(e) => setRepSearch(e.target.value)}
                placeholder="Search employee..."
                className="h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
              />
            </div>
          </Card>

          {isLoadingReport ? (
            <div className="flex items-center justify-center p-16 text-slate-500 gap-2">
              <Spinner size="md" />
              <span className="text-xs">Generating attendance report...</span>
            </div>
          ) : reportData ? (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
                <Card className="p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Total Hours</div>
                  <div className="text-xl font-extrabold text-primary mt-1">
                    {reportData.summary.totalWorkingFormatted}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Records</div>
                  <div className="text-xl font-extrabold text-slate-900 mt-1">
                    {reportData.summary.totalRecords}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Present</div>
                  <div className="text-xl font-extrabold text-emerald-600 mt-1">
                    {reportData.summary.presentCount}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Late</div>
                  <div className="text-xl font-extrabold text-amber-600 mt-1">
                    {reportData.summary.lateCount}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Half Day</div>
                  <div className="text-xl font-extrabold text-indigo-600 mt-1">
                    {reportData.summary.halfDayCount}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Absent</div>
                  <div className="text-xl font-extrabold text-rose-600 mt-1">
                    {reportData.summary.absentCount}
                  </div>
                </Card>
              </div>

              {reportData.employeeBreakdown.length === 0 ? (
                <EmptyState
                  icon={<BarChart3 className="w-6 h-6" />}
                  title="No report data found"
                  description="No attendance entries matched this report filter. You can still download an empty CSV/Excel template if needed."
                />
              ) : (
                <div className="bg-white border border-slate-200/90 rounded-2xl shadow-card overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/70 text-xs font-bold text-slate-700">
                    Employee-Wise Summary ({reportData.employeeBreakdown.length} employees)
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase">
                          <th className="py-3 px-4">Employee</th>
                          <th className="py-3 px-4">Present</th>
                          <th className="py-3 px-4">Late</th>
                          <th className="py-3 px-4">Half Day</th>
                          <th className="py-3 px-4">Absent</th>
                          <th className="py-3 px-4">Incomplete</th>
                          <th className="py-3 px-4 text-right">Total Hours</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {reportData.employeeBreakdown.map((row) => (
                          <tr key={row.employeeId} className="hover:bg-slate-50/60">
                            <td className="py-3 px-4">
                              <div className="font-semibold text-slate-900">{row.fullName}</div>
                              <div className="text-[11px] text-slate-500">
                                {row.employeeCode ? `${row.employeeCode} • ` : ''}
                                {row.email}
                              </div>
                            </td>
                            <td className="py-3 px-4 font-semibold text-emerald-700">
                              {row.presentCount}
                            </td>
                            <td className="py-3 px-4 font-semibold text-amber-700">
                              {row.lateCount}
                            </td>
                            <td className="py-3 px-4 font-semibold text-indigo-700">
                              {row.halfDayCount}
                            </td>
                            <td className="py-3 px-4 font-semibold text-rose-700">
                              {row.absentCount}
                            </td>
                            <td className="py-3 px-4 text-slate-600">{row.incompleteCount}</td>
                            <td className="py-3 px-4 text-right font-bold text-slate-900">
                              {row.totalWorkingFormatted}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>
      )}

      {/* 5. ATTENDANCE SETTINGS */}
      {activeTab === 'settings' && (
        <Card className="p-6 max-w-2xl">
          <form onSubmit={handleSaveSettings} className="space-y-5">
            <div>
              <h2 className="text-base font-bold text-slate-900">Company Attendance Settings</h2>
              <p className="text-xs text-slate-500 mt-1">
                Changes apply to future records without rewriting historical attendance snapshots. Grace period is permanently fixed at 15 minutes, and Half-Day applies below 50% of scheduled duration.
              </p>
            </div>

            {settingsError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-red-500" />
                <span>{settingsError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Office Start Time
                </label>
                <input
                  type="time"
                  value={officeStart}
                  onChange={(e) => setOfficeStart(e.target.value)}
                  required
                  className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Office Closing Time
                </label>
                <input
                  type="time"
                  value={officeEnd}
                  onChange={(e) => setOfficeEnd(e.target.value)}
                  required
                  className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Company Timezone
                </label>
                <input
                  type="text"
                  value={timezoneInput}
                  onChange={(e) => setTimezoneInput(e.target.value)}
                  required
                  placeholder="Asia/Kolkata"
                  className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-2">
                Working Days of the Week
              </label>
              <div className="flex flex-wrap gap-2">
                {WEEKDAY_NAMES.map((dayName, idx) => {
                  const selected = workingDays.includes(idx);
                  return (
                    <button
                      key={dayName}
                      type="button"
                      onClick={() =>
                        setWorkingDays((prev) =>
                          prev.includes(idx) ? prev.filter((d) => d !== idx) : [...prev, idx].sort()
                        )
                      }
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                        selected
                          ? 'bg-primary text-white border-primary'
                          : 'bg-white text-slate-600 border-slate-200'
                      }`}
                    >
                      {dayName}
                    </button>
                  );
                })}
              </div>
            </div>

            {settings && (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 text-xs text-slate-600 grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  Scheduled: <strong>{settings.scheduledDurationMinutes} mins</strong>
                </div>
                <div>
                  50% Half-Day Cutoff: <strong>{Math.round(settings.halfDayThresholdMinutes)} mins</strong>
                </div>
                <div>
                  Grace Period: <strong>15 mins (Fixed)</strong>
                </div>
              </div>
            )}

            <div className="flex justify-end pt-2 border-t border-slate-100">
              <Button type="submit" variant="primary" size="sm" isLoading={isSavingSettings}>
                Save Settings
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* 6. COMPANY HOLIDAYS */}
      {activeTab === 'holidays' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-xs text-slate-500">
              Employees are excluded from automatic absent marking on configured company holidays.
            </p>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setHolDate('');
                setHolName('');
                setHolDesc('');
                setHolError(null);
                setHolidayModalMode('create');
              }}
              leftIcon={<Plus className="w-3.5 h-3.5" />}
            >
              Add Holiday
            </Button>
          </div>

          {isLoadingHolidays ? (
            <div className="flex items-center justify-center p-12 text-slate-500 gap-2">
              <Spinner size="md" />
              <span className="text-xs">Loading holidays...</span>
            </div>
          ) : holidays.length === 0 ? (
            <EmptyState
              icon={<CalendarDays className="w-6 h-6" />}
              title="No company holidays configured"
              description="Add national or organization holidays to exclude those dates from automatic absent marking."
              actionLabel="Add Holiday"
              onAction={() => {
                setHolDate('');
                setHolName('');
                setHolDesc('');
                setHolError(null);
                setHolidayModalMode('create');
              }}
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {holidays.map((h) => (
                <Card key={h._id} className="p-4 flex flex-col justify-between gap-3">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-bold text-primary bg-primary-50 px-2 py-0.5 rounded">
                        {h.date}
                      </span>
                      <div className="flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setHolDate(h.date);
                            setHolName(h.name);
                            setHolDesc(h.description || '');
                            setHolError(null);
                            setHolidayModalMode(h);
                          }}
                          className="h-7 px-2"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setDeleteHolidayTarget(h)}
                          className="h-7 px-2 text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </div>
                    <h3 className="text-sm font-bold text-slate-900 mt-2">{h.name}</h3>
                    {h.description && (
                      <p className="text-xs text-slate-500 mt-1">{h.description}</p>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Manual Edit Modal */}
      <Modal
        isOpen={!!editingRecord}
        onClose={() => setEditingRecord(null)}
        title="Manual Attendance Correction"
        description={
          editingRecord
            ? `${editingRecord.employee?.fullName || 'Employee'} • ${editingRecord.attendanceDate} (${
                editingRecord.scheduleSnapshot.timezone
              })`
            : ''
        }
      >
        <form onSubmit={handleSaveEditRecord} className="space-y-4">
          {editError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
              {editError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Check-In Time (HH:mm)
              </label>
              <input
                type="time"
                value={editCheckIn}
                onChange={(e) => setEditCheckIn(e.target.value)}
                className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Check-Out Time (HH:mm)
              </label>
              <input
                type="time"
                value={editCheckOut}
                onChange={(e) => setEditCheckOut(e.target.value)}
                className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Status Override
            </label>
            <select
              value={editStatus}
              onChange={(e) => setEditStatus(e.target.value as AttendanceStatus | 'AUTO')}
              className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="AUTO">Auto-Calculate From Timestamps</option>
              <option value="PRESENT">PRESENT</option>
              <option value="LATE">LATE</option>
              <option value="HALF_DAY">HALF_DAY</option>
              <option value="ABSENT">ABSENT</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Remarks</label>
            <textarea
              value={editRemarks}
              onChange={(e) => setEditRemarks(e.target.value)}
              rows={2}
              maxLength={500}
              className="w-full p-2.5 text-xs border border-slate-200 rounded-lg resize-none"
              placeholder="Audit remarks for manual adjustment..."
            />
          </div>

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditingRecord(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" isLoading={isSavingEdit}>
              Save Correction
            </Button>
          </div>
        </form>
      </Modal>

      {/* Manual Create Modal */}
      <Modal
        isOpen={isCreateManualOpen}
        onClose={() => setIsCreateManualOpen(false)}
        title="Add Manual Attendance Record"
        description={`Recorded in ${tz} company timezone.`}
      >
        <form onSubmit={handleCreateManual} className="space-y-4">
          {createError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
              {createError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Employee</label>
              <select
                value={createEmpId}
                onChange={(e) => setCreateEmpId(e.target.value)}
                required
                className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg bg-white"
              >
                <option value="">Select Employee</option>
                {nonAdminEmployees.map((emp) => (
                  <option key={emp.user._id} value={emp.user._id}>
                    {emp.user.fullName}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Date</label>
              <input
                type="date"
                value={createDate}
                max={todayIso}
                onChange={(e) => setCreateDate(e.target.value)}
                required
                className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Check-In</label>
              <input
                type="time"
                value={createCheckIn}
                onChange={(e) => setCreateCheckIn(e.target.value)}
                className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Check-Out</label>
              <input
                type="time"
                value={createCheckOut}
                onChange={(e) => setCreateCheckOut(e.target.value)}
                className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Status</label>
            <select
              value={createStatus}
              onChange={(e) => setCreateStatus(e.target.value as AttendanceStatus | 'AUTO')}
              className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="AUTO">Auto-Calculate</option>
              <option value="PRESENT">PRESENT</option>
              <option value="LATE">LATE</option>
              <option value="HALF_DAY">HALF_DAY</option>
              <option value="ABSENT">ABSENT</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Remarks</label>
            <input
              type="text"
              value={createRemarks}
              onChange={(e) => setCreateRemarks(e.target.value)}
              maxLength={500}
              className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
              placeholder="Optional HR remarks..."
            />
          </div>

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setIsCreateManualOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" isLoading={isSavingCreate}>
              Create Record
            </Button>
          </div>
        </form>
      </Modal>

      {/* Review Correction Confirm Modal */}
      <ConfirmDialog
        isOpen={!!reviewTarget}
        onClose={() => setReviewTarget(null)}
        onConfirm={handleConfirmReview}
        isLoading={isReviewing}
        variant={reviewTarget?.decision === 'APPROVED' ? 'primary' : 'danger'}
        title={
          reviewTarget?.decision === 'APPROVED'
            ? 'Approve Attendance Correction?'
            : 'Reject Attendance Correction?'
        }
        description={
          reviewTarget
            ? `${
                reviewTarget.decision === 'APPROVED'
                  ? 'Approving will update the attendance record and recalculate working hours and status.'
                  : 'Rejecting will keep existing attendance records unchanged.'
              }`
            : ''
        }
        confirmLabel={reviewTarget?.decision === 'APPROVED' ? 'Approve' : 'Reject'}
      >
        <div className="mt-3">
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            Review Remarks (Optional)
          </label>
          <input
            type="text"
            value={reviewRemarks}
            onChange={(e) => setReviewRemarks(e.target.value)}
            maxLength={500}
            placeholder="Add optional decision note..."
            className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg"
          />
        </div>
      </ConfirmDialog>

      {/* Holiday Add/Edit Modal */}
      <Modal
        isOpen={!!holidayModalMode}
        onClose={() => setHolidayModalMode(null)}
        title={holidayModalMode === 'create' ? 'Add Company Holiday' : 'Edit Company Holiday'}
      >
        <form onSubmit={handleSaveHoliday} className="space-y-4">
          {holError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
              {holError}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Holiday Date</label>
            <input
              type="date"
              value={holDate}
              onChange={(e) => setHolDate(e.target.value)}
              required
              className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Holiday Name</label>
            <input
              type="text"
              value={holName}
              onChange={(e) => setHolName(e.target.value)}
              minLength={2}
              maxLength={100}
              required
              className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Description (Optional)
            </label>
            <input
              type="text"
              value={holDesc}
              onChange={(e) => setHolDesc(e.target.value)}
              maxLength={300}
              className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
            />
          </div>

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setHolidayModalMode(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" isLoading={isSavingHoliday}>
              Save Holiday
            </Button>
          </div>
        </form>
      </Modal>

      {/* Delete Holiday Confirm Dialog */}
      <ConfirmDialog
        isOpen={!!deleteHolidayTarget}
        onClose={() => setDeleteHolidayTarget(null)}
        onConfirm={handleDeleteHoliday}
        isLoading={isDeletingHoliday}
        variant="danger"
        title="Delete Company Holiday?"
        description={
          deleteHolidayTarget
            ? `Remove "${deleteHolidayTarget.name}" (${deleteHolidayTarget.date}) from company holidays?`
            : ''
        }
        confirmLabel="Delete Holiday"
      />
    </div>
  );
};
