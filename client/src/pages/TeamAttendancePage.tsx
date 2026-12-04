import React, { useState, useEffect, useCallback } from 'react';
import {
  Users,
  Search,
  RefreshCw,
  AlertCircle,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Lock,
} from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Spinner } from '../components/ui/Spinner';
import { EmptyState } from '../components/ui/EmptyState';
import { ApiClientError } from '../lib/api';
import {
  attendanceApi,
  formatTimeOnlyInTz,
  getLocalDateStringInTz,
  getLocalMonthStringInTz,
} from '../lib/attendanceApi';
import {
  ATTENDANCE_STATUS_LABELS,
  AttendancePagination,
  AttendanceRecord,
  AttendanceStatus,
  AttendanceSummaryStats,
} from '../types/attendance';

export const TeamAttendancePage: React.FC = () => {
  const [periodMode, setPeriodMode] = useState<'DAILY' | 'MONTHLY'>('MONTHLY');
  const [dateFilter, setDateFilter] = useState(getLocalDateStringInTz());
  const [monthFilter, setMonthFilter] = useState(getLocalMonthStringInTz());
  const [statusFilter, setStatusFilter] = useState<AttendanceStatus | 'ALL'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);

  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [directReportsCount, setDirectReportsCount] = useState(0);
  const [pagination, setPagination] = useState<AttendancePagination>({
    page: 1,
    limit: 20,
    total: 0,
    totalPages: 1,
  });
  const [summary, setSummary] = useState<AttendanceSummaryStats>({
    totalRecords: 0,
    presentCount: 0,
    lateCount: 0,
    halfDayCount: 0,
    absentCount: 0,
    incompleteCount: 0,
    totalWorkingMinutes: 0,
    totalWorkingFormatted: '0h 0m',
  });
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadTeamAttendance = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await attendanceApi.getTeamAttendance({
        date: periodMode === 'DAILY' ? dateFilter : undefined,
        month: periodMode === 'MONTHLY' ? monthFilter : undefined,
        status: statusFilter !== 'ALL' ? statusFilter : undefined,
        search: searchQuery.trim() || undefined,
        page,
        limit: 20,
      });
      setRecords(data.records);
      setPagination(data.pagination);
      setSummary(data.summary);
      setDirectReportsCount(data.directReportsCount);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Failed to load direct-report attendance'
      );
    } finally {
      setIsLoading(false);
    }
  }, [periodMode, dateFilter, monthFilter, statusFilter, searchQuery, page]);

  useEffect(() => {
    loadTeamAttendance();
  }, [loadTeamAttendance]);

  const statusVariant = (status: AttendanceStatus) => {
    if (status === 'PRESENT') return 'success' as const;
    if (status === 'LATE') return 'warning' as const;
    if (status === 'HALF_DAY') return 'primary' as const;
    return 'error' as const;
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-card flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Users className="w-5 h-5 text-primary" />
            Direct Reports Attendance
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Read-only attendance visibility strictly for employees reporting directly to you (project membership does not grant attendance access).
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 bg-slate-100 px-2.5 py-1 rounded-full">
            <Lock className="w-3 h-3" />
            View Only ({directReportsCount} direct reports)
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={loadTeamAttendance}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            Refresh
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Card className="p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase">Records</div>
          <div className="text-xl font-extrabold text-slate-900 mt-1">{summary.totalRecords}</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase">Present</div>
          <div className="text-xl font-extrabold text-emerald-600 mt-1">
            {summary.presentCount}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase">Late</div>
          <div className="text-xl font-extrabold text-amber-600 mt-1">{summary.lateCount}</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase">Half Day</div>
          <div className="text-xl font-extrabold text-indigo-600 mt-1">
            {summary.halfDayCount}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase">Absent</div>
          <div className="text-xl font-extrabold text-rose-600 mt-1">{summary.absentCount}</div>
        </Card>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
          <button
            type="button"
            onClick={() => {
              setPeriodMode('DAILY');
              setPage(1);
            }}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
              periodMode === 'DAILY' ? 'bg-primary text-white' : 'text-slate-600'
            }`}
          >
            Daily
          </button>
          <button
            type="button"
            onClick={() => {
              setPeriodMode('MONTHLY');
              setPage(1);
            }}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
              periodMode === 'MONTHLY' ? 'bg-primary text-white' : 'text-slate-600'
            }`}
          >
            Monthly
          </button>
        </div>

        {periodMode === 'DAILY' ? (
          <input
            type="date"
            value={dateFilter}
            onChange={(e) => {
              setDateFilter(e.target.value);
              setPage(1);
            }}
            className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
          />
        ) : (
          <input
            type="month"
            value={monthFilter}
            onChange={(e) => {
              setMonthFilter(e.target.value);
              setPage(1);
            }}
            className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
          />
        )}

        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setPage(1);
            }}
            placeholder="Search direct reports by name, email, or code..."
            className="w-full h-9.5 pl-9 pr-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-800"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as AttendanceStatus | 'ALL');
            setPage(1);
          }}
          className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
        >
          <option value="ALL">All Statuses</option>
          <option value="PRESENT">Present</option>
          <option value="LATE">Late</option>
          <option value="HALF_DAY">Half Day</option>
          <option value="ABSENT">Absent</option>
        </select>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center p-16 text-slate-500 gap-2">
          <Spinner size="md" />
          <span className="text-xs">Loading direct-report attendance...</span>
        </div>
      ) : error ? (
        <div className="p-6 bg-red-50 border border-red-200 rounded-xl flex items-center justify-between text-xs text-red-700">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-500" />
            <span>{error}</span>
          </div>
          <Button size="sm" variant="outline" onClick={loadTeamAttendance}>
            Retry
          </Button>
        </div>
      ) : records.length === 0 ? (
        <EmptyState
          icon={<Calendar className="w-6 h-6" />}
          title="No attendance records found"
          description="No direct-report attendance records match your selected period and filters."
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
                  <th className="py-3 px-4">Working Hours</th>
                  <th className="py-3 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {records.map((rec) => (
                  <tr key={rec._id} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-4">
                      <div className="font-semibold text-slate-900">
                        {rec.employee?.fullName || 'Employee'}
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
                        <Badge variant={statusVariant(rec.status)} size="sm" dot>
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
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="px-4 py-3 border-t border-slate-100 bg-slate-50/50 flex items-center justify-between text-xs text-slate-500">
            <span>
              Page {pagination.page} of {pagination.totalPages} ({pagination.total} records)
            </span>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={pagination.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                leftIcon={<ChevronLeft className="w-3.5 h-3.5" />}
              >
                Prev
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                rightIcon={<ChevronRight className="w-3.5 h-3.5" />}
              >
                Next
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
