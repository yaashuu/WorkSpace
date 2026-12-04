import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Users,
  UserPlus,
  Search,
  RefreshCw,
  AlertCircle,
  ShieldCheck,
  Edit3,
  History,
  KeyRound,
  Eye,
  ChevronLeft,
  ChevronRight,
  ArrowUpDown,
} from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Avatar } from '../components/ui/Avatar';
import { Spinner } from '../components/ui/Spinner';
import { EmptyState } from '../components/ui/EmptyState';
import { CreateEmployeeModal } from '../components/employees/CreateEmployeeModal';
import { EditEmployeeModal } from '../components/employees/EditEmployeeModal';
import { employeeApi } from '../lib/employeeApi';
import { ApiClientError } from '../lib/api';
import { AuthUser, GlobalRole } from '../types/auth';
import {
  EmployeeRecord,
  EmployeePagination,
  HrAuditLogEntry,
  EmploymentType,
  EMPLOYMENT_TYPE_LABELS,
  ManagerRelationshipFilter,
} from '../types/employee';

export interface EmployeesPageProps {
  currentUser: AuthUser;
  onSelectEmployee?: (employeeId: string) => void;
  onTriggerToast: (
    type: 'success' | 'error' | 'warning' | 'info',
    title: string,
    message?: string
  ) => void;
}

const getRoleBadgeProps = (
  role: GlobalRole
): { label: string; variant: 'primary' | 'warning' | 'success' | 'neutral' } => {
  switch (role) {
    case 'ADMIN':
      return { label: 'Admin', variant: 'warning' };
    case 'HR_MANAGER':
      return { label: 'HR Manager', variant: 'primary' };
    case 'MANAGER':
      return { label: 'Manager', variant: 'success' };
    case 'EMPLOYEE':
    default:
      return { label: 'Employee', variant: 'neutral' };
  }
};

type SortOption =
  | 'createdAt:desc'
  | 'fullName:asc'
  | 'fullName:desc'
  | 'joiningDate:desc'
  | 'joiningDate:asc';

const PAGE_SIZE = 10;

export const EmployeesPage: React.FC<EmployeesPageProps> = ({
  currentUser,
  onSelectEmployee,
  onTriggerToast,
}) => {
  const isAdminOrHr =
    currentUser.globalRole === 'ADMIN' || currentUser.globalRole === 'HR_MANAGER';
  const isManagerViewer = currentUser.globalRole === 'MANAGER';

  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [availableManagers, setAvailableManagers] = useState<EmployeeRecord[]>([]);
  const [pagination, setPagination] = useState<EmployeePagination>({
    page: 1,
    limit: PAGE_SIZE,
    total: 0,
    totalPages: 1,
  });
  const [auditLogs, setAuditLogs] = useState<HrAuditLogEntry[]>([]);
  const [activeTab, setActiveTab] = useState<'DIRECTORY' | 'AUDIT'>('DIRECTORY');
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingAudit, setIsLoadingAudit] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<GlobalRole | 'ALL'>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');
  const [employmentTypeFilter, setEmploymentTypeFilter] = useState<EmploymentType | 'ALL'>('ALL');
  const [relationshipFilter, setRelationshipFilter] = useState<
    ManagerRelationshipFilter | 'ALL'
  >('ALL');
  const [sortOption, setSortOption] = useState<SortOption>('createdAt:desc');
  const [page, setPage] = useState(1);

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [editingTarget, setEditingTarget] = useState<EmployeeRecord | null>(null);

  const loadDirectory = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const [sortBy, sortOrder] = sortOption.split(':') as [
        'fullName' | 'joiningDate' | 'createdAt',
        'asc' | 'desc',
      ];
      const res = await employeeApi.getDirectory({
        role: roleFilter !== 'ALL' ? roleFilter : undefined,
        status: statusFilter !== 'ALL' ? statusFilter : undefined,
        employmentType: employmentTypeFilter !== 'ALL' ? employmentTypeFilter : undefined,
        relationship:
          isManagerViewer && relationshipFilter !== 'ALL' ? relationshipFilter : undefined,
        search: searchQuery.trim() || undefined,
        sortBy,
        sortOrder,
        page,
        limit: PAGE_SIZE,
      });
      setEmployees(res.employees);
      setPagination(res.pagination);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load employees');
    } finally {
      setIsLoading(false);
    }
  }, [
    roleFilter,
    statusFilter,
    employmentTypeFilter,
    relationshipFilter,
    isManagerViewer,
    searchQuery,
    sortOption,
    page,
  ]);

  const loadAvailableManagers = useCallback(async () => {
    if (!isAdminOrHr) return;
    try {
      const managers = await employeeApi.getAllDirectoryEntries({
        role: 'MANAGER',
        status: 'ACTIVE',
      });
      setAvailableManagers(managers);
    } catch {
      // Non-blocking fallback
    }
  }, [isAdminOrHr]);

  const loadAuditLogs = useCallback(async () => {
    if (!isAdminOrHr) return;
    setIsLoadingAudit(true);
    try {
      const res = await employeeApi.getAuditLogs({ limit: 40 });
      setAuditLogs(res.auditLogs);
    } catch (err) {
      onTriggerToast(
        'error',
        'Audit Logs Unavailable',
        err instanceof Error ? err.message : 'Could not fetch HR audit logs'
      );
    } finally {
      setIsLoadingAudit(false);
    }
  }, [isAdminOrHr, onTriggerToast]);

  useEffect(() => {
    loadDirectory();
  }, [loadDirectory]);

  useEffect(() => {
    loadAvailableManagers();
  }, [loadAvailableManagers]);

  useEffect(() => {
    if (activeTab === 'AUDIT' && isAdminOrHr) {
      loadAuditLogs();
    }
  }, [activeTab, isAdminOrHr, loadAuditLogs]);

  const stats = useMemo(() => {
    const activeInPage = employees.filter((e) => e.user.isActive).length;
    const inactiveInPage = employees.filter((e) => !e.user.isActive).length;
    const managersInPage = employees.filter(
      (e) => e.user.globalRole === 'MANAGER' && e.user.isActive
    ).length;
    const pendingResetInPage = employees.filter((e) => e.user.mustChangePassword).length;
    return {
      totalMatching: pagination.total,
      activeInPage,
      inactiveInPage,
      managersInPage,
      pendingResetInPage,
    };
  }, [employees, pagination.total]);

  const formatAuditAction = (action: string) => {
    return action.replace(/_/g, ' ').toLowerCase();
  };

  const resetFilters = () => {
    setSearchQuery('');
    setRoleFilter('ALL');
    setStatusFilter('ALL');
    setEmploymentTypeFilter('ALL');
    setRelationshipFilter('ALL');
    setSortOption('createdAt:desc');
    setPage(1);
  };

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    roleFilter !== 'ALL' ||
    statusFilter !== 'ALL' ||
    employmentTypeFilter !== 'ALL' ||
    relationshipFilter !== 'ALL';

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-card flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Users className="w-5 h-5 text-primary" />
            {isManagerViewer ? 'Manager Employee Directory' : 'Employee Directory & Provisioning'}
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            {isManagerViewer
              ? 'View your direct reports and members of projects you lead as Primary Project Manager.'
              : 'Manage employee accounts, global roles, reporting managers, and employment status.'}
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              loadDirectory();
              loadAvailableManagers();
              if (activeTab === 'AUDIT' && isAdminOrHr) loadAuditLogs();
            }}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            Refresh
          </Button>
          {isAdminOrHr && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => setIsCreateOpen(true)}
              leftIcon={<UserPlus className="w-4 h-4" />}
            >
              Add Employee
            </Button>
          )}
        </div>
      </div>

      {/* Summary Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
            {isManagerViewer ? 'Authorized Employees' : 'Matching Accounts'}
          </div>
          <div className="text-2xl font-extrabold text-slate-900 mt-1">{stats.totalMatching}</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
            Active (On Page)
          </div>
          <div className="text-2xl font-extrabold text-emerald-600 mt-1">{stats.activeInPage}</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
            Inactive (On Page)
          </div>
          <div className="text-2xl font-extrabold text-rose-600 mt-1">{stats.inactiveInPage}</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
            {isAdminOrHr ? 'Pending Password Setup' : 'Managers (On Page)'}
          </div>
          <div className="text-2xl font-extrabold text-amber-600 mt-1">
            {isAdminOrHr ? stats.pendingResetInPage : stats.managersInPage}
          </div>
        </Card>
      </div>

      {/* Tabs (Audit tab strictly restricted to Admin & HR_MANAGER) */}
      {isAdminOrHr && (
        <div className="flex items-center gap-2 border-b border-slate-200">
          <button
            type="button"
            onClick={() => setActiveTab('DIRECTORY')}
            className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'DIRECTORY'
                ? 'border-primary text-primary'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            Directory ({pagination.total})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('AUDIT')}
            className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'AUDIT'
                ? 'border-primary text-primary'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            HR Audit Log
          </button>
        </div>
      )}

      {activeTab === 'DIRECTORY' || !isAdminOrHr ? (
        <>
          {/* Search, Filters & Sort Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <div className="relative lg:col-span-2">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search by name, email, or employee code..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                className="w-full h-9.5 pl-9 pr-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
              />
            </div>

            <select
              value={roleFilter}
              onChange={(e) => {
                setRoleFilter(e.target.value as GlobalRole | 'ALL');
                setPage(1);
              }}
              aria-label="Filter by role"
              className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-700 cursor-pointer"
            >
              <option value="ALL">All Roles</option>
              {isAdminOrHr && <option value="ADMIN">Admin</option>}
              {isAdminOrHr && <option value="HR_MANAGER">HR Manager</option>}
              <option value="MANAGER">Manager</option>
              <option value="EMPLOYEE">Employee</option>
            </select>

            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as 'ALL' | 'ACTIVE' | 'INACTIVE');
                setPage(1);
              }}
              aria-label="Filter by employment status"
              className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-700 cursor-pointer"
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
            </select>

            <select
              value={employmentTypeFilter}
              onChange={(e) => {
                setEmploymentTypeFilter(e.target.value as EmploymentType | 'ALL');
                setPage(1);
              }}
              aria-label="Filter by employment type"
              className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-700 cursor-pointer"
            >
              <option value="ALL">All Types</option>
              <option value="FULL_TIME">Full-Time</option>
              <option value="PART_TIME">Part-Time</option>
              <option value="CONTRACT">Contract</option>
              <option value="INTERN">Intern</option>
            </select>

            <div className="relative flex items-center">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 absolute left-3 pointer-events-none" />
              <select
                value={sortOption}
                onChange={(e) => {
                  setSortOption(e.target.value as SortOption);
                  setPage(1);
                }}
                aria-label="Sort employees"
                className="w-full h-9.5 pl-8 pr-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-700 cursor-pointer"
              >
                <option value="createdAt:desc">Sort: Newest Added</option>
                <option value="fullName:asc">Sort: Name (A–Z)</option>
                <option value="fullName:desc">Sort: Name (Z–A)</option>
                <option value="joiningDate:desc">Sort: Joining (Newest)</option>
                <option value="joiningDate:asc">Sort: Joining (Oldest)</option>
              </select>
            </div>
          </div>

          {isManagerViewer && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-semibold text-slate-500">Relationship Scope:</span>
              {(
                [
                  { id: 'ALL', label: 'All Authorized' },
                  { id: 'DIRECT_REPORT', label: 'Direct Reports' },
                  { id: 'PROJECT_MEMBER', label: 'Project Members' },
                  { id: 'BOTH', label: 'Both' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setRelationshipFilter(opt.id);
                    setPage(1);
                  }}
                  className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                    relationshipFilter === opt.id
                      ? 'bg-primary text-white border-primary'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          {isLoading ? (
            <div className="flex items-center justify-center p-16 text-slate-500 gap-2">
              <Spinner size="md" />
              <span className="text-xs">Loading employee directory...</span>
            </div>
          ) : error ? (
            <div className="p-6 bg-red-50 border border-red-200 rounded-xl flex items-center justify-between text-xs text-red-700">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-red-500" />
                <span>{error}</span>
              </div>
              <Button size="sm" variant="outline" onClick={loadDirectory}>
                Retry
              </Button>
            </div>
          ) : employees.length === 0 ? (
            <EmptyState
              icon={<Users className="w-6 h-6" />}
              title="No matching employees"
              description={
                hasActiveFilters
                  ? 'No employees match the current search and filter criteria.'
                  : isManagerViewer
                  ? 'You currently have no direct reports or members on projects you lead.'
                  : 'Create an employee account to populate the directory.'
              }
              actionLabel={
                hasActiveFilters ? 'Clear Filters' : isAdminOrHr ? 'Add Employee' : undefined
              }
              onAction={
                hasActiveFilters
                  ? resetFilters
                  : isAdminOrHr
                  ? () => setIsCreateOpen(true)
                  : undefined
              }
            />
          ) : (
            <div className="bg-white border border-slate-200/90 rounded-2xl shadow-card overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                      <th className="py-3 px-4">Employee</th>
                      <th className="py-3 px-4">Code &amp; Type</th>
                      <th className="py-3 px-4">Global Role</th>
                      <th className="py-3 px-4">
                        {isManagerViewer ? 'Visibility Context' : 'Reporting Manager'}
                      </th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {employees.map((item) => {
                      const roleInfo = getRoleBadgeProps(item.user.globalRole);
                      const isInactive =
                        !item.user.isActive ||
                        item.employeeProfile?.employmentStatus === 'INACTIVE';
                      const canEdit =
                        isAdminOrHr &&
                        item.user.globalRole !== 'ADMIN' &&
                        (currentUser.globalRole === 'ADMIN' ||
                          item.user.globalRole !== 'HR_MANAGER');

                      return (
                        <tr
                          key={item.user._id}
                          className={`hover:bg-slate-50/70 transition-colors ${
                            isInactive ? 'bg-slate-50/50 opacity-85' : ''
                          }`}
                        >
                          <td className="py-3.5 px-4">
                            <div className="flex items-center gap-3">
                              <Avatar
                                name={item.user.fullName}
                                src={item.user.avatarUrl || undefined}
                                size="sm"
                              />
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-900 flex items-center gap-1.5 flex-wrap">
                                  <button
                                    type="button"
                                    onClick={() => onSelectEmployee?.(item.user._id)}
                                    className="hover:text-primary hover:underline text-left cursor-pointer"
                                  >
                                    {item.user.fullName}
                                  </button>
                                  {item.user._id === currentUser._id && (
                                    <span className="text-[10px] font-semibold bg-slate-100 text-slate-500 px-1.5 py-0.2 rounded">
                                      You
                                    </span>
                                  )}
                                  {isAdminOrHr && item.user.mustChangePassword && (
                                    <span
                                      className="inline-flex items-center gap-0.5 text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200 px-1.5 py-0.2 rounded"
                                      title="Must change temporary password on next login"
                                    >
                                      <KeyRound className="w-2.5 h-2.5" />
                                      Temp Password
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-500 truncate">
                                  {item.user.email}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="py-3.5 px-4 text-slate-600">
                            <div className="font-mono text-[11px] font-semibold text-slate-700">
                              {item.employeeProfile?.employeeCode || '—'}
                            </div>
                            {item.employeeProfile && (
                              <div className="text-[11px] text-slate-400">
                                {EMPLOYMENT_TYPE_LABELS[item.employeeProfile.employmentType] ||
                                  item.employeeProfile.employmentType}
                                {item.employeeProfile.joiningDate &&
                                  ` • ${new Date(item.employeeProfile.joiningDate).toLocaleDateString()}`}
                              </div>
                            )}
                          </td>
                          <td className="py-3.5 px-4">
                            <Badge variant={roleInfo.variant} size="sm">
                              {roleInfo.label}
                            </Badge>
                          </td>
                          <td className="py-3.5 px-4 text-slate-600">
                            {isManagerViewer && item.relationshipContext ? (
                              <div className="flex flex-wrap gap-1">
                                {item.relationshipContext.isDirectReport && (
                                  <Badge variant="primary" size="sm">
                                    Direct Report
                                  </Badge>
                                )}
                                {item.relationshipContext.isProjectMember && (
                                  <Badge variant="success" size="sm">
                                    Project (
                                    {item.relationshipContext.managedProjects
                                      .map((p) => p.key)
                                      .join(', ')}
                                    )
                                  </Badge>
                                )}
                              </div>
                            ) : item.employeeProfile?.reportingManager ? (
                              <div>
                                <div className="font-medium text-slate-800">
                                  {item.employeeProfile.reportingManager.fullName}
                                </div>
                                <div className="text-[11px] text-slate-400">
                                  {item.employeeProfile.reportingManager.email}
                                </div>
                              </div>
                            ) : (
                              <span className="text-slate-400">Unassigned</span>
                            )}
                          </td>
                          <td className="py-3.5 px-4">
                            <Badge variant={isInactive ? 'error' : 'success'} size="sm" dot>
                              {isInactive ? 'Inactive' : 'Active'}
                            </Badge>
                          </td>
                          <td className="py-3.5 px-4 text-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {onSelectEmployee && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => onSelectEmployee(item.user._id)}
                                  leftIcon={<Eye className="w-3.5 h-3.5" />}
                                  className="text-xs h-8"
                                >
                                  View
                                </Button>
                              )}
                              {canEdit ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setEditingTarget(item)}
                                  leftIcon={<Edit3 className="w-3.5 h-3.5" />}
                                  className="text-xs h-8"
                                >
                                  Manage
                                </Button>
                              ) : isAdminOrHr ? (
                                <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 px-2">
                                  <ShieldCheck className="w-3.5 h-3.5" />
                                  Protected
                                </span>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Pagination Controls */}
              {pagination.total > 0 && (
                <div className="px-4 py-3 border-t border-slate-100 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-slate-500">
                  <div>
                    Showing{' '}
                    <span className="font-semibold text-slate-700">
                      {(pagination.page - 1) * pagination.limit + 1}
                    </span>
                    –
                    <span className="font-semibold text-slate-700">
                      {Math.min(pagination.page * pagination.limit, pagination.total)}
                    </span>{' '}
                    of <span className="font-semibold text-slate-700">{pagination.total}</span>{' '}
                    employees
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pagination.page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      leftIcon={<ChevronLeft className="w-3.5 h-3.5" />}
                    >
                      Previous
                    </Button>
                    <span className="text-xs font-medium text-slate-700 px-1">
                      Page {pagination.page} of {pagination.totalPages}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pagination.page >= pagination.totalPages}
                      onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                      rightIcon={<ChevronRight className="w-3.5 h-3.5" />}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <Card className="p-0 overflow-hidden">
          {isLoadingAudit ? (
            <div className="p-12 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Spinner size="sm" />
              <span>Loading HR audit logs...</span>
            </div>
          ) : auditLogs.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-400">
              No HR audit log entries recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {auditLogs.map((log) => (
                <div key={log._id} className="p-4 flex items-start justify-between gap-4 text-xs">
                  <div className="space-y-0.5">
                    <div className="text-slate-800">
                      <span className="font-semibold">
                        {log.actor?.fullName || 'System'}
                      </span>{' '}
                      <span className="text-slate-500">{formatAuditAction(log.action)}</span>{' '}
                      {log.targetUser && (
                        <span className="font-semibold">{log.targetUser.fullName}</span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {log.action} &bull; {log.entityType}
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-400 shrink-0">
                    {new Date(log.createdAt).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {isAdminOrHr && (
        <>
          <CreateEmployeeModal
            isOpen={isCreateOpen}
            onClose={() => setIsCreateOpen(false)}
            actorRole={currentUser.globalRole}
            onEmployeeCreated={() => {
              loadDirectory();
              loadAvailableManagers();
            }}
            onTriggerToast={onTriggerToast}
          />

          <EditEmployeeModal
            isOpen={!!editingTarget}
            onClose={() => setEditingTarget(null)}
            target={editingTarget}
            currentUser={currentUser}
            availableManagers={availableManagers}
            onEmployeeUpdated={() => {
              loadDirectory();
              loadAvailableManagers();
            }}
            onTriggerToast={onTriggerToast}
          />
        </>
      )}
    </div>
  );
};
