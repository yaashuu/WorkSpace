import React, { useState, useEffect, useCallback } from 'react';
import {
  CalendarOff,
  Plus,
  RefreshCw,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Ban,
  Undo2,
  AlertCircle,
  Search,
  ChevronLeft,
  ChevronRight,
  Info,
  ShieldCheck,
  Users,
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
import { leaveApi } from '../lib/leaveApi';
import { getLocalDateStringInTz } from '../lib/attendanceApi';
import {
  LEAVE_DURATION_LABELS,
  LEAVE_STATUS_LABELS,
  LEAVE_TYPE_LABELS,
  LeaveApproverRole,
  LeaveDurationType,
  LeavePagination,
  LeaveRequestRecord,
  LeaveStatus,
  LeaveType,
} from '../types/leave';

export type LeavePageTab = 'my-leave' | 'team-leave' | 'manage-leave';

export interface LeavePageProps {
  initialTab?: LeavePageTab;
  onTabChange?: (tab: LeavePageTab) => void;
  onTriggerToast: (
    type: 'success' | 'error' | 'warning' | 'info',
    title: string,
    message?: string
  ) => void;
}

const getStatusVariant = (
  status: LeaveStatus
): 'warning' | 'success' | 'error' | 'neutral' | 'primary' => {
  switch (status) {
    case 'APPROVED':
      return 'success';
    case 'PENDING':
      return 'warning';
    case 'REJECTED':
      return 'error';
    case 'CANCELLED':
    case 'WITHDRAWN':
    default:
      return 'neutral';
  }
};

const formatIsoShort = (iso: string | null | undefined): string => {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
};

const formatApproverLabel = (req: LeaveRequestRecord): string => {
  if (req.assignedApprover) {
    return `${req.assignedApprover.fullName} (Reporting Manager)`;
  }
  if (req.assignedApproverRole === 'ADMIN') return 'Administrator Approval Queue';
  if (req.assignedApproverRole === 'HR_MANAGER') return 'HR Manager Approval Queue';
  return 'Reporting Manager';
};

export const LeavePage: React.FC<LeavePageProps> = ({
  initialTab,
  onTabChange,
  onTriggerToast,
}) => {
  const { user } = useAuth();
  const globalRole = user?.globalRole ?? 'EMPLOYEE';

  const isAdmin = globalRole === 'ADMIN';
  const isHrManager = globalRole === 'HR_MANAGER';
  const isManager = globalRole === 'MANAGER';
  const canApplyPersonalLeave = !isAdmin;
  const canSeeTeamTab = isManager;
  const canSeeOrgTab = isAdmin || isHrManager;

  const resolveDefaultTab = useCallback((): LeavePageTab => {
    if (initialTab === 'my-leave' && canApplyPersonalLeave) return 'my-leave';
    if (initialTab === 'team-leave' && canSeeTeamTab) return 'team-leave';
    if (initialTab === 'manage-leave' && canSeeOrgTab) return 'manage-leave';
    if (isAdmin) return 'manage-leave';
    return 'my-leave';
  }, [initialTab, canApplyPersonalLeave, canSeeTeamTab, canSeeOrgTab, isAdmin]);

  const [activeTab, setActiveTab] = useState<LeavePageTab>(resolveDefaultTab);

  useEffect(() => {
    setActiveTab(resolveDefaultTab());
  }, [resolveDefaultTab]);

  const switchTab = (tab: LeavePageTab) => {
    setActiveTab(tab);
    onTabChange?.(tab);
  };

  const todayIso = getLocalDateStringInTz();

  // My Leave state
  const [myLeaves, setMyLeaves] = useState<LeaveRequestRecord[]>([]);
  const [myStatusFilter, setMyStatusFilter] = useState<LeaveStatus | 'ALL'>('ALL');
  const [myTypeFilter, setMyTypeFilter] = useState<LeaveType | 'ALL'>('ALL');
  const [myPage, setMyPage] = useState(1);
  const [myPagination, setMyPagination] = useState<LeavePagination>({
    page: 1,
    limit: 15,
    total: 0,
    totalPages: 1,
  });
  const [isLoadingMy, setIsLoadingMy] = useState(false);

  // Apply modal state
  const [isApplyOpen, setIsApplyOpen] = useState(false);
  const [applyType, setApplyType] = useState<LeaveType>('CASUAL_LEAVE');
  const [applyDuration, setApplyDuration] = useState<LeaveDurationType>('FULL_DAY');
  const [applyStartDate, setApplyStartDate] = useState(todayIso);
  const [applyEndDate, setApplyEndDate] = useState(todayIso);
  const [applyReason, setApplyReason] = useState('');
  const [applyError, setApplyError] = useState<string | null>(null);
  const [isSubmittingApply, setIsSubmittingApply] = useState(false);

  // Team Leave (Manager) state
  const [teamMode, setTeamMode] = useState<'PENDING' | 'ALL'>('PENDING');
  const [teamLeaves, setTeamLeaves] = useState<LeaveRequestRecord[]>([]);
  const [teamPage, setTeamPage] = useState(1);
  const [teamPagination, setTeamPagination] = useState<LeavePagination>({
    page: 1,
    limit: 15,
    total: 0,
    totalPages: 1,
  });
  const [isLoadingTeam, setIsLoadingTeam] = useState(false);

  // Organization Leave (Admin / HR_MANAGER) state
  const [orgViewMode, setOrgViewMode] = useState<
    'ALL' | 'AWAITING_HR' | 'AWAITING_RM' | 'DECIDED'
  >('ALL');
  const [orgStatusFilter, setOrgStatusFilter] = useState<LeaveStatus | 'ALL'>('ALL');
  const [orgTypeFilter, setOrgTypeFilter] = useState<LeaveType | 'ALL'>('ALL');
  const [orgSearch, setOrgSearch] = useState('');
  const [orgLeaves, setOrgLeaves] = useState<LeaveRequestRecord[]>([]);
  const [orgPage, setOrgPage] = useState(1);
  const [orgPagination, setOrgPagination] = useState<LeavePagination>({
    page: 1,
    limit: 20,
    total: 0,
    totalPages: 1,
  });
  const [isLoadingOrg, setIsLoadingOrg] = useState(false);

  // Action Dialog States
  const [withdrawTarget, setWithdrawTarget] = useState<LeaveRequestRecord | null>(null);
  const [isWithdrawing, setIsWithdrawing] = useState(false);

  const [approveTarget, setApproveTarget] = useState<LeaveRequestRecord | null>(null);
  const [isApproving, setIsApproving] = useState(false);

  const [rejectTarget, setRejectTarget] = useState<LeaveRequestRecord | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [isRejecting, setIsRejecting] = useState(false);

  const [overrideTarget, setOverrideTarget] = useState<LeaveRequestRecord | null>(null);
  const [overrideDecision, setOverrideDecision] = useState<'APPROVED' | 'REJECTED'>('APPROVED');
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideError, setOverrideError] = useState<string | null>(null);
  const [isOverriding, setIsOverriding] = useState(false);

  const [cancelTarget, setCancelTarget] = useState<LeaveRequestRecord | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);

  const loadMyLeaves = useCallback(async () => {
    if (!canApplyPersonalLeave) return;
    setIsLoadingMy(true);
    try {
      const data = await leaveApi.getMyLeaves({
        status: myStatusFilter !== 'ALL' ? myStatusFilter : undefined,
        leaveType: myTypeFilter !== 'ALL' ? myTypeFilter : undefined,
        page: myPage,
        limit: 15,
      });
      setMyLeaves(data.leaveRequests);
      setMyPagination(data.pagination);
    } catch (err) {
      onTriggerToast(
        'error',
        'Failed to Load Personal Leave',
        err instanceof ApiClientError ? err.message : 'Unable to load leave history'
      );
    } finally {
      setIsLoadingMy(false);
    }
  }, [canApplyPersonalLeave, myStatusFilter, myTypeFilter, myPage, onTriggerToast]);

  const loadTeamLeaves = useCallback(async () => {
    if (!canSeeTeamTab) return;
    setIsLoadingTeam(true);
    try {
      const data =
        teamMode === 'PENDING'
          ? await leaveApi.getPendingLeaves({ page: teamPage, limit: 15 })
          : await leaveApi.listLeaves({ page: teamPage, limit: 15 });
      setTeamLeaves(data.leaveRequests);
      setTeamPagination(data.pagination);
    } catch (err) {
      onTriggerToast(
        'error',
        'Failed to Load Team Leave',
        err instanceof ApiClientError ? err.message : 'Unable to load direct-report requests'
      );
    } finally {
      setIsLoadingTeam(false);
    }
  }, [canSeeTeamTab, teamMode, teamPage, onTriggerToast]);

  const loadOrgLeaves = useCallback(async () => {
    if (!canSeeOrgTab) return;
    setIsLoadingOrg(true);
    try {
      let status: LeaveStatus | undefined = orgStatusFilter !== 'ALL' ? orgStatusFilter : undefined;
      let awaitingRole: LeaveApproverRole | undefined;

      if (orgViewMode === 'AWAITING_HR') {
        status = 'PENDING';
        awaitingRole = 'HR_MANAGER';
      } else if (orgViewMode === 'AWAITING_RM') {
        status = 'PENDING';
        awaitingRole = 'MANAGER';
      }

      const data = await leaveApi.listLeaves({
        status,
        awaitingRole,
        leaveType: orgTypeFilter !== 'ALL' ? orgTypeFilter : undefined,
        search: orgSearch.trim() || undefined,
        page: orgPage,
        limit: 20,
      });

      const rows =
        orgViewMode === 'DECIDED'
          ? data.leaveRequests.filter(
              (r) =>
                (r.status === 'APPROVED' || r.status === 'REJECTED') &&
                (!isHrManager || r.decidedByRole === 'MANAGER')
            )
          : data.leaveRequests;

      setOrgLeaves(rows);
      setOrgPagination(data.pagination);
    } catch (err) {
      onTriggerToast(
        'error',
        'Failed to Load Organization Leave',
        err instanceof ApiClientError ? err.message : 'Unable to load leave records'
      );
    } finally {
      setIsLoadingOrg(false);
    }
  }, [
    canSeeOrgTab,
    orgViewMode,
    orgStatusFilter,
    orgTypeFilter,
    orgSearch,
    orgPage,
    isHrManager,
    onTriggerToast,
  ]);

  const refreshActiveTab = useCallback(async () => {
    if (activeTab === 'my-leave') await loadMyLeaves();
    if (activeTab === 'team-leave') await loadTeamLeaves();
    if (activeTab === 'manage-leave') await loadOrgLeaves();
  }, [activeTab, loadMyLeaves, loadTeamLeaves, loadOrgLeaves]);

  useEffect(() => {
    refreshActiveTab();
  }, [refreshActiveTab]);

  const handleApplySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setApplyError(null);
    const effectiveEnd = applyDuration === 'HALF_DAY' ? applyStartDate : applyEndDate;
    if (!applyStartDate || !effectiveEnd) {
      setApplyError('Please select valid start and end dates.');
      return;
    }
    if (applyReason.trim().length < 5) {
      setApplyError('Please provide a clear reason (minimum 5 characters).');
      return;
    }

    setIsSubmittingApply(true);
    try {
      const created = await leaveApi.applyLeave({
        leaveType: applyType,
        startDate: applyStartDate,
        endDate: effectiveEnd,
        durationType: applyDuration,
        reason: applyReason.trim(),
      });
      onTriggerToast(
        'success',
        'Leave Request Submitted',
        `${LEAVE_TYPE_LABELS[created.leaveType]} for ${created.totalLeaveDays} working day(s) submitted.`
      );
      setIsApplyOpen(false);
      setApplyReason('');
      await refreshActiveTab();
    } catch (err) {
      setApplyError(err instanceof ApiClientError ? err.message : 'Failed to submit leave request');
    } finally {
      setIsSubmittingApply(false);
    }
  };

  const handleConfirmWithdraw = async () => {
    if (!withdrawTarget) return;
    setIsWithdrawing(true);
    try {
      await leaveApi.withdrawLeave(withdrawTarget._id);
      onTriggerToast('info', 'Request Withdrawn', 'Your pending leave request was withdrawn.');
      setWithdrawTarget(null);
      await refreshActiveTab();
    } catch (err) {
      onTriggerToast(
        'error',
        'Withdraw Failed',
        err instanceof ApiClientError ? err.message : 'Could not withdraw request'
      );
    } finally {
      setIsWithdrawing(false);
    }
  };

  const handleConfirmApprove = async () => {
    if (!approveTarget) return;
    setIsApproving(true);
    try {
      await leaveApi.approveLeave(approveTarget._id);
      onTriggerToast('success', 'Leave Approved', 'Leave request has been approved.');
      setApproveTarget(null);
      await refreshActiveTab();
    } catch (err) {
      onTriggerToast(
        'error',
        'Approval Blocked',
        err instanceof ApiClientError ? err.message : 'Failed to approve leave request'
      );
    } finally {
      setIsApproving(false);
    }
  };

  const handleSubmitReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    setRejectError(null);
    if (rejectReason.trim().length < 5) {
      setRejectError('Rejection reason must be at least 5 characters.');
      return;
    }
    setIsRejecting(true);
    try {
      await leaveApi.rejectLeave(rejectTarget._id, rejectReason.trim());
      onTriggerToast('info', 'Leave Rejected', 'Leave request was rejected.');
      setRejectTarget(null);
      setRejectReason('');
      await refreshActiveTab();
    } catch (err) {
      setRejectError(err instanceof ApiClientError ? err.message : 'Failed to reject leave');
    } finally {
      setIsRejecting(false);
    }
  };

  const openOverrideModal = (rec: LeaveRequestRecord) => {
    setOverrideTarget(rec);
    setOverrideDecision(rec.status === 'APPROVED' ? 'REJECTED' : 'APPROVED');
    setOverrideReason('');
    setOverrideError(null);
  };

  const handleSubmitOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overrideTarget) return;
    setOverrideError(null);
    if (overrideReason.trim().length < 5) {
      setOverrideError('Override reason must be at least 5 characters.');
      return;
    }
    setIsOverriding(true);
    try {
      await leaveApi.overrideLeave(overrideTarget._id, {
        decision: overrideDecision,
        overrideReason: overrideReason.trim(),
      });
      onTriggerToast(
        'success',
        'Leave Decision Overridden',
        `Decision updated to ${LEAVE_STATUS_LABELS[overrideDecision]}.`
      );
      setOverrideTarget(null);
      await refreshActiveTab();
    } catch (err) {
      setOverrideError(err instanceof ApiClientError ? err.message : 'Failed to override decision');
    } finally {
      setIsOverriding(false);
    }
  };

  const handleSubmitCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget) return;
    setCancelError(null);
    if (cancelReason.trim().length < 5) {
      setCancelError('Cancellation reason must be at least 5 characters.');
      return;
    }
    setIsCancelling(true);
    try {
      await leaveApi.cancelLeave(cancelTarget._id, cancelReason.trim());
      onTriggerToast('info', 'Approved Leave Cancelled', 'Leave has been cancelled cleanly.');
      setCancelTarget(null);
      setCancelReason('');
      await refreshActiveTab();
    } catch (err) {
      setCancelError(err instanceof ApiClientError ? err.message : 'Failed to cancel leave');
    } finally {
      setIsCancelling(false);
    }
  };

  const renderRequestDetails = (rec: LeaveRequestRecord, showEmployee: boolean) => (
    <div className="space-y-1.5 flex-1 min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        {showEmployee && (
          <span className="text-sm font-bold text-slate-900">
            {rec.employee?.fullName || 'Employee'}
          </span>
        )}
        {showEmployee && rec.employee?.employeeCode && (
          <span className="font-mono text-[11px] bg-slate-100 px-1.5 py-0.5 rounded text-slate-700">
            {rec.employee.employeeCode}
          </span>
        )}
        <Badge variant="primary" size="sm">
          {LEAVE_TYPE_LABELS[rec.leaveType]}
        </Badge>
        <Badge variant="neutral" size="sm">
          {LEAVE_DURATION_LABELS[rec.durationType]} &bull; {rec.totalLeaveDays}{' '}
          {rec.totalLeaveDays === 1 ? 'day' : 'days'}
        </Badge>
        <Badge variant={getStatusVariant(rec.status)} size="sm" dot>
          {LEAVE_STATUS_LABELS[rec.status]}
        </Badge>
      </div>

      <div className="text-xs font-semibold text-slate-800">
        {rec.startDate === rec.endDate ? rec.startDate : `${rec.startDate} to ${rec.endDate}`}
        <span className="font-normal text-slate-500 ml-2">
          (Counted working dates: {rec.eligibleDates.join(', ')})
        </span>
      </div>

      <p className="text-xs text-slate-700">{rec.reason}</p>

      <div className="text-[11px] text-slate-500 flex flex-wrap gap-x-4 gap-y-1">
        <span>Routed to: {formatApproverLabel(rec)}</span>
        <span>Submitted: {formatIsoShort(rec.createdAt)}</span>
        {rec.approver && rec.status === 'APPROVED' && (
          <span className="text-emerald-700">
            Approved by {rec.approver.fullName} ({formatIsoShort(rec.approvedAt)})
          </span>
        )}
        {rec.rejector && rec.status === 'REJECTED' && (
          <span className="text-rose-700">
            Rejected by {rec.rejector.fullName} ({formatIsoShort(rec.rejectedAt)})
          </span>
        )}
        {rec.canceller && rec.status === 'CANCELLED' && (
          <span className="text-slate-600">
            Cancelled by {rec.canceller.fullName} ({formatIsoShort(rec.cancelledAt)})
          </span>
        )}
      </div>

      {rec.rejectionReason && rec.status === 'REJECTED' && (
        <div className="text-xs text-rose-700 bg-rose-50 border border-rose-100 rounded-lg px-2.5 py-1.5">
          <strong>Rejection Reason:</strong> {rec.rejectionReason}
        </div>
      )}
      {rec.cancellationReason && rec.status === 'CANCELLED' && (
        <div className="text-xs text-slate-700 bg-slate-100 border border-slate-200 rounded-lg px-2.5 py-1.5">
          <strong>Cancellation Reason:</strong> {rec.cancellationReason}
        </div>
      )}
      {rec.overrideReason && rec.previousDecision && (
        <div className="text-xs text-indigo-800 bg-indigo-50 border border-indigo-100 rounded-lg px-2.5 py-1.5">
          <strong>Overridden</strong> from{' '}
          <span className="font-semibold">{rec.previousDecision.status}</span>
          {rec.overrider ? ` by ${rec.overrider.fullName}` : ''} — {rec.overrideReason}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-card flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <CalendarOff className="w-5 h-5 text-primary" />
            Leave Management
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            {isAdmin
              ? 'Review, approve, reject, override, and cancel employee and HR Manager leave requests.'
              : isHrManager
              ? 'Manage personal leave requests and administer organization-wide leave approvals, overrides, and cancellations.'
              : isManager
              ? 'Apply for personal leave and review leave requests submitted by your direct reports.'
              : 'Submit leave requests, track approval status, and withdraw pending requests.'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={refreshActiveTab}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            Refresh
          </Button>
          {canApplyPersonalLeave && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setApplyError(null);
                setApplyStartDate(todayIso);
                setApplyEndDate(todayIso);
                setIsApplyOpen(true);
              }}
              leftIcon={<Plus className="w-3.5 h-3.5" />}
            >
              Apply Leave
            </Button>
          )}
        </div>
      </div>

      {/* Role-aware Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {canApplyPersonalLeave && (
          <button
            type="button"
            onClick={() => switchTab('my-leave')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
              activeTab === 'my-leave'
                ? 'bg-primary text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <CalendarOff className="w-3.5 h-3.5" />
            My Leave Requests
          </button>
        )}
        {canSeeTeamTab && (
          <button
            type="button"
            onClick={() => switchTab('team-leave')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
              activeTab === 'team-leave'
                ? 'bg-primary text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            Direct Report Requests
          </button>
        )}
        {canSeeOrgTab && (
          <button
            type="button"
            onClick={() => switchTab('manage-leave')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
              activeTab === 'manage-leave'
                ? 'bg-primary text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Organization Leave
          </button>
        )}
      </div>

      {/* TAB 1: MY LEAVE (Employee, Manager, HR_MANAGER) */}
      {activeTab === 'my-leave' && canApplyPersonalLeave && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={myStatusFilter}
              onChange={(e) => {
                setMyStatusFilter(e.target.value as LeaveStatus | 'ALL');
                setMyPage(1);
              }}
              className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
            >
              <option value="ALL">All Statuses</option>
              <option value="PENDING">Pending</option>
              <option value="APPROVED">Approved</option>
              <option value="REJECTED">Rejected</option>
              <option value="CANCELLED">Cancelled</option>
              <option value="WITHDRAWN">Withdrawn</option>
            </select>

            <select
              value={myTypeFilter}
              onChange={(e) => {
                setMyTypeFilter(e.target.value as LeaveType | 'ALL');
                setMyPage(1);
              }}
              className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
            >
              <option value="ALL">All Leave Types</option>
              <option value="CASUAL_LEAVE">Casual Leave</option>
              <option value="SICK_LEAVE">Sick Leave</option>
              <option value="UNPAID_LEAVE">Unpaid Leave</option>
            </select>
          </div>

          {isLoadingMy ? (
            <div className="flex items-center justify-center p-16 text-slate-500 gap-2">
              <Spinner size="md" />
              <span className="text-xs">Loading your leave requests...</span>
            </div>
          ) : myLeaves.length === 0 ? (
            <EmptyState
              icon={<CalendarOff className="w-6 h-6" />}
              title="No leave requests found"
              description="Submit a leave request when needed. Weekly offs and company holidays are excluded automatically."
              actionLabel="Apply Leave"
              onAction={() => {
                setApplyError(null);
                setIsApplyOpen(true);
              }}
            />
          ) : (
            <div className="space-y-3">
              {myLeaves.map((rec) => (
                <Card
                  key={rec._id}
                  className="p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4"
                >
                  {renderRequestDetails(rec, false)}
                  {rec.status === 'PENDING' && (
                    <div className="shrink-0">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setWithdrawTarget(rec)}
                        leftIcon={<Undo2 className="w-3.5 h-3.5" />}
                      >
                        Withdraw
                      </Button>
                    </div>
                  )}
                </Card>
              ))}

              <div className="flex items-center justify-between text-xs text-slate-500 pt-2">
                <span>
                  Page {myPagination.page} of {myPagination.totalPages} ({myPagination.total})
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={myPagination.page <= 1}
                    onClick={() => setMyPage((p) => Math.max(1, p - 1))}
                    leftIcon={<ChevronLeft className="w-3.5 h-3.5" />}
                  >
                    Prev
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={myPagination.page >= myPagination.totalPages}
                    onClick={() => setMyPage((p) => p + 1)}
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

      {/* TAB 2: DIRECT REPORT REQUESTS (Manager Only) */}
      {activeTab === 'team-leave' && canSeeTeamTab && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
              <button
                type="button"
                onClick={() => {
                  setTeamMode('PENDING');
                  setTeamPage(1);
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                  teamMode === 'PENDING' ? 'bg-primary text-white' : 'text-slate-600'
                }`}
              >
                Pending Review
              </button>
              <button
                type="button"
                onClick={() => {
                  setTeamMode('ALL');
                  setTeamPage(1);
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                  teamMode === 'ALL' ? 'bg-primary text-white' : 'text-slate-600'
                }`}
              >
                All Direct Reports History
              </button>
            </div>
            <span className="text-[11px] text-slate-500">
              Scoped strictly to employees reporting directly to you (excludes project-only members).
            </span>
          </div>

          {isLoadingTeam ? (
            <div className="flex items-center justify-center p-16 text-slate-500 gap-2">
              <Spinner size="md" />
              <span className="text-xs">Loading direct-report leave requests...</span>
            </div>
          ) : teamLeaves.length === 0 ? (
            <EmptyState
              icon={<Users className="w-6 h-6" />}
              title="No direct-report leave requests"
              description="No leave requests match this view for your direct reports."
            />
          ) : (
            <div className="space-y-3">
              {teamLeaves.map((rec) => (
                <Card
                  key={rec._id}
                  className="p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4"
                >
                  {renderRequestDetails(rec, true)}
                  {rec.status === 'PENDING' && rec.employeeId !== user?._id && (
                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setRejectTarget(rec);
                          setRejectReason('');
                          setRejectError(null);
                        }}
                        leftIcon={<XCircle className="w-3.5 h-3.5 text-red-600" />}
                      >
                        Reject
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => setApproveTarget(rec)}
                        leftIcon={<CheckCircle2 className="w-3.5 h-3.5" />}
                      >
                        Approve
                      </Button>
                    </div>
                  )}
                </Card>
              ))}

              <div className="flex items-center justify-between text-xs text-slate-500 pt-2">
                <span>
                  Page {teamPagination.page} of {teamPagination.totalPages} ({teamPagination.total})
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={teamPagination.page <= 1}
                    onClick={() => setTeamPage((p) => Math.max(1, p - 1))}
                    leftIcon={<ChevronLeft className="w-3.5 h-3.5" />}
                  >
                    Prev
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={teamPagination.page >= teamPagination.totalPages}
                    onClick={() => setTeamPage((p) => p + 1)}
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

      {/* TAB 3: ORGANIZATION LEAVE MANAGEMENT (Admin & HR_MANAGER) */}
      {activeTab === 'manage-leave' && canSeeOrgTab && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'ALL', label: 'All Requests' },
                { id: 'AWAITING_HR', label: 'Awaiting HR Action' },
                { id: 'AWAITING_RM', label: 'Awaiting Reporting Manager' },
                { id: 'DECIDED', label: 'Override Eligible' },
              ] as const
            ).map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => {
                  setOrgViewMode(v.id);
                  setOrgPage(1);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                  orgViewMode === v.id
                    ? 'bg-primary text-white border-primary'
                    : 'bg-white text-slate-600 border-slate-200'
                }`}
              >
                {v.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={orgSearch}
                onChange={(e) => {
                  setOrgSearch(e.target.value);
                  setOrgPage(1);
                }}
                placeholder="Search employee by name, email, or code..."
                className="w-full h-9.5 pl-9 pr-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-800"
              />
            </div>

            {orgViewMode === 'ALL' && (
              <select
                value={orgStatusFilter}
                onChange={(e) => {
                  setOrgStatusFilter(e.target.value as LeaveStatus | 'ALL');
                  setOrgPage(1);
                }}
                className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
              >
                <option value="ALL">All Statuses</option>
                <option value="PENDING">Pending</option>
                <option value="APPROVED">Approved</option>
                <option value="REJECTED">Rejected</option>
                <option value="CANCELLED">Cancelled</option>
                <option value="WITHDRAWN">Withdrawn</option>
              </select>
            )}

            <select
              value={orgTypeFilter}
              onChange={(e) => {
                setOrgTypeFilter(e.target.value as LeaveType | 'ALL');
                setOrgPage(1);
              }}
              className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
            >
              <option value="ALL">All Leave Types</option>
              <option value="CASUAL_LEAVE">Casual Leave</option>
              <option value="SICK_LEAVE">Sick Leave</option>
              <option value="UNPAID_LEAVE">Unpaid Leave</option>
            </select>
          </div>

          {isLoadingOrg ? (
            <div className="flex items-center justify-center p-16 text-slate-500 gap-2">
              <Spinner size="md" />
              <span className="text-xs">Loading organization leave records...</span>
            </div>
          ) : orgLeaves.length === 0 ? (
            <EmptyState
              icon={<CalendarOff className="w-6 h-6" />}
              title="No leave requests found"
              description="No organization leave requests match your selected filters."
            />
          ) : (
            <div className="space-y-3">
              {orgLeaves.map((rec) => {
                const isSelf = Boolean(user?._id && rec.employeeId === user._id);
                const isHrTarget = rec.applicantRole === 'HR_MANAGER';
                const canPendingReview =
                  rec.status === 'PENDING' &&
                  !isSelf &&
                  (isAdmin ||
                    (isHrManager &&
                      !isHrTarget &&
                      rec.assignedApproverRole === 'HR_MANAGER'));
                const canOverride =
                  (rec.status === 'APPROVED' || rec.status === 'REJECTED') &&
                  !isSelf &&
                  (isAdmin ||
                    (isHrManager && !isHrTarget && rec.decidedByRole === 'MANAGER'));
                const canCancel =
                  rec.status === 'APPROVED' &&
                  !isSelf &&
                  (isAdmin || (isHrManager && !isHrTarget));

                return (
                  <Card
                    key={rec._id}
                    className="p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4"
                  >
                    {renderRequestDetails(rec, true)}

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {isSelf && (rec.status === 'PENDING' || rec.status === 'APPROVED' || rec.status === 'REJECTED') && (
                        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600">
                          Own Request (Admin Review Required)
                        </span>
                      )}

                      {!isSelf && isHrManager && isHrTarget && (
                        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                          Requires Admin Action
                        </span>
                      )}

                      {!isSelf &&
                        isHrManager &&
                        !isHrTarget &&
                        rec.status === 'PENDING' &&
                        rec.assignedApproverRole === 'MANAGER' && (
                          <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                            Awaiting Reporting Manager
                          </span>
                        )}

                      {canPendingReview && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setRejectTarget(rec);
                              setRejectReason('');
                              setRejectError(null);
                            }}
                            leftIcon={<XCircle className="w-3.5 h-3.5 text-red-600" />}
                          >
                            Reject
                          </Button>
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => setApproveTarget(rec)}
                            leftIcon={<CheckCircle2 className="w-3.5 h-3.5" />}
                          >
                            Approve
                          </Button>
                        </>
                      )}

                      {canOverride && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openOverrideModal(rec)}
                          leftIcon={<RotateCcw className="w-3.5 h-3.5 text-indigo-600" />}
                        >
                          Override Decision
                        </Button>
                      )}

                      {canCancel && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setCancelTarget(rec);
                            setCancelReason('');
                            setCancelError(null);
                          }}
                          leftIcon={<Ban className="w-3.5 h-3.5 text-rose-600" />}
                        >
                          Cancel Leave
                        </Button>
                      )}
                    </div>
                  </Card>
                );
              })}

              <div className="flex items-center justify-between text-xs text-slate-500 pt-2">
                <span>
                  Page {orgPagination.page} of {orgPagination.totalPages} ({orgPagination.total})
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={orgPagination.page <= 1}
                    onClick={() => setOrgPage((p) => Math.max(1, p - 1))}
                    leftIcon={<ChevronLeft className="w-3.5 h-3.5" />}
                  >
                    Prev
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={orgPagination.page >= orgPagination.totalPages}
                    onClick={() => setOrgPage((p) => p + 1)}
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

      {/* APPLY LEAVE MODAL */}
      <Modal
        isOpen={isApplyOpen}
        onClose={() => setIsApplyOpen(false)}
        title="Apply for Leave"
        description="Working days and company holidays are excluded automatically on submission."
      >
        <form onSubmit={handleApplySubmit} className="space-y-4">
          {applyError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{applyError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Leave Type</label>
              <select
                value={applyType}
                onChange={(e) => setApplyType(e.target.value as LeaveType)}
                className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg bg-white"
              >
                <option value="CASUAL_LEAVE">Casual Leave</option>
                <option value="SICK_LEAVE">Sick Leave</option>
                <option value="UNPAID_LEAVE">Unpaid Leave</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Duration Option
              </label>
              <select
                value={applyDuration}
                onChange={(e) => {
                  const val = e.target.value as LeaveDurationType;
                  setApplyDuration(val);
                  if (val === 'HALF_DAY') {
                    setApplyEndDate(applyStartDate);
                  }
                }}
                className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg bg-white"
              >
                <option value="FULL_DAY">Full Day</option>
                <option value="HALF_DAY">Half Day (0.5 day)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Start Date</label>
              <input
                type="date"
                min={todayIso}
                value={applyStartDate}
                onChange={(e) => {
                  setApplyStartDate(e.target.value);
                  if (applyDuration === 'HALF_DAY' || applyEndDate < e.target.value) {
                    setApplyEndDate(e.target.value);
                  }
                }}
                required
                className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">End Date</label>
              <input
                type="date"
                min={applyStartDate || todayIso}
                disabled={applyDuration === 'HALF_DAY'}
                value={applyDuration === 'HALF_DAY' ? applyStartDate : applyEndDate}
                onChange={(e) => setApplyEndDate(e.target.value)}
                required
                className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg disabled:bg-slate-100"
              />
            </div>
          </div>

          <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-600 flex items-start gap-2">
            <Info className="w-3.5 h-3.5 text-primary shrink-0 mt-0.5" />
            <span>
              Leave duration counts only configured company working days excluding holidays.
              Half-day leave applies strictly to a single eligible working day (0.5 day).
            </span>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Reason</label>
            <textarea
              rows={3}
              required
              minLength={5}
              maxLength={500}
              value={applyReason}
              onChange={(e) => setApplyReason(e.target.value)}
              placeholder="Provide a clear reason for your leave request..."
              className="w-full p-2.5 text-xs border border-slate-200 rounded-lg"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setIsApplyOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" isLoading={isSubmittingApply}>
              Submit Leave Request
            </Button>
          </div>
        </form>
      </Modal>

      {/* WITHDRAW CONFIRM */}
      <ConfirmDialog
        isOpen={Boolean(withdrawTarget)}
        onClose={() => setWithdrawTarget(null)}
        onConfirm={handleConfirmWithdraw}
        isLoading={isWithdrawing}
        variant="warning"
        title="Withdraw Leave Request?"
        description={
          withdrawTarget
            ? `Withdraw your pending ${LEAVE_TYPE_LABELS[withdrawTarget.leaveType]} request (${withdrawTarget.startDate} to ${withdrawTarget.endDate})?`
            : ''
        }
        confirmLabel="Withdraw"
      />

      {/* APPROVE CONFIRM */}
      <ConfirmDialog
        isOpen={Boolean(approveTarget)}
        onClose={() => setApproveTarget(null)}
        onConfirm={handleConfirmApprove}
        isLoading={isApproving}
        variant="primary"
        title="Approve Leave Request?"
        description={
          approveTarget
            ? `Approve ${approveTarget.totalLeaveDays} working day(s) of ${
                LEAVE_TYPE_LABELS[approveTarget.leaveType]
              } for ${approveTarget.employee?.fullName || 'this employee'} (${
                approveTarget.startDate
              } to ${approveTarget.endDate})?`
            : ''
        }
        confirmLabel="Approve Leave"
      />

      {/* REJECT MODAL */}
      <Modal
        isOpen={Boolean(rejectTarget)}
        onClose={() => setRejectTarget(null)}
        title="Reject Leave Request"
        description={
          rejectTarget
            ? `${rejectTarget.employee?.fullName || 'Employee'} • ${rejectTarget.startDate} to ${
                rejectTarget.endDate
              }`
            : ''
        }
      >
        <form onSubmit={handleSubmitReject} className="space-y-4">
          {rejectError && (
            <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
              {rejectError}
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Mandatory Rejection Reason
            </label>
            <textarea
              rows={3}
              required
              minLength={5}
              maxLength={500}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Explain why the leave request is being rejected..."
              className="w-full p-2.5 text-xs border border-slate-200 rounded-lg"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setRejectTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" size="sm" isLoading={isRejecting}>
              Reject Leave
            </Button>
          </div>
        </form>
      </Modal>

      {/* OVERRIDE DECISION MODAL */}
      <Modal
        isOpen={Boolean(overrideTarget)}
        onClose={() => setOverrideTarget(null)}
        title="Override Leave Decision"
        description={
          overrideTarget
            ? `Current status: ${overrideTarget.status} (${
                overrideTarget.employee?.fullName || 'Employee'
              })`
            : ''
        }
      >
        <form onSubmit={handleSubmitOverride} className="space-y-4">
          {overrideError && (
            <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
              {overrideError}
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">New Decision</label>
            <select
              value={overrideDecision}
              onChange={(e) => setOverrideDecision(e.target.value as 'APPROVED' | 'REJECTED')}
              className="w-full h-9.5 px-3 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="APPROVED">Approve Request</option>
              <option value="REJECTED">Reject Request</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Mandatory Override Reason
            </label>
            <textarea
              rows={3}
              required
              minLength={5}
              maxLength={500}
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              placeholder="Document the audit reason for overriding the previous decision..."
              className="w-full p-2.5 text-xs border border-slate-200 rounded-lg"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setOverrideTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" isLoading={isOverriding}>
              Confirm Override
            </Button>
          </div>
        </form>
      </Modal>

      {/* CANCEL APPROVED LEAVE MODAL */}
      <Modal
        isOpen={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        title="Cancel Approved Leave"
        description={
          cancelTarget
            ? `${cancelTarget.employee?.fullName || 'Employee'} • ${cancelTarget.startDate} to ${
                cancelTarget.endDate
              }`
            : ''
        }
      >
        <form onSubmit={handleSubmitCancel} className="space-y-4">
          {cancelError && (
            <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
              {cancelError}
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Mandatory Cancellation Reason
            </label>
            <textarea
              rows={3}
              required
              minLength={5}
              maxLength={500}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Provide the reason for cancelling this approved leave..."
              className="w-full p-2.5 text-xs border border-slate-200 rounded-lg"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setCancelTarget(null)}>
              Back
            </Button>
            <Button type="submit" variant="danger" size="sm" isLoading={isCancelling}>
              Cancel Approved Leave
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
