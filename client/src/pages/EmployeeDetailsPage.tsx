import React, { useState, useEffect, useCallback } from 'react';
import {
  ArrowLeft,
  Mail,
  Briefcase,
  Calendar,
  FolderKanban,
  ShieldAlert,
  AlertCircle,
  Edit3,
  RefreshCw,
  UserCheck,
  ShieldCheck,
  UserCircle,
} from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Avatar } from '../components/ui/Avatar';
import { Spinner } from '../components/ui/Spinner';
import { EditEmployeeModal } from '../components/employees/EditEmployeeModal';
import { employeeApi } from '../lib/employeeApi';
import { ApiClientError } from '../lib/api';
import { AuthUser, GlobalRole } from '../types/auth';
import { EmployeeRecord, EMPLOYMENT_TYPE_LABELS } from '../types/employee';

export interface EmployeeDetailsPageProps {
  employeeId: string;
  currentUser: AuthUser;
  onBack: () => void;
  onNavigateToEmployee?: (employeeId: string) => void;
  onNavigateToProject?: (projectId: string) => void;
  onNavigateToMyProfile?: () => void;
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

export const EmployeeDetailsPage: React.FC<EmployeeDetailsPageProps> = ({
  employeeId,
  currentUser,
  onBack,
  onNavigateToEmployee,
  onNavigateToProject,
  onNavigateToMyProfile,
  onTriggerToast,
}) => {
  const [record, setRecord] = useState<EmployeeRecord | null>(null);
  const [availableManagers, setAvailableManagers] = useState<EmployeeRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorState, setErrorState] = useState<{ status?: number; message: string } | null>(null);
  const [isEditOpen, setIsEditOpen] = useState(false);

  const isAdminOrHr =
    currentUser.globalRole === 'ADMIN' || currentUser.globalRole === 'HR_MANAGER';

  const loadDetails = useCallback(async () => {
    setIsLoading(true);
    setErrorState(null);
    try {
      const data = await employeeApi.getEmployeeById(employeeId);
      setRecord(data);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorState({ status: err.statusCode, message: err.message });
      } else {
        setErrorState({ message: 'Failed to load employee details' });
      }
    } finally {
      setIsLoading(false);
    }
  }, [employeeId]);

  useEffect(() => {
    loadDetails();
  }, [loadDetails]);

  const handleOpenEdit = async () => {
    if (!isAdminOrHr) return;
    try {
      const managers = await employeeApi.getAllDirectoryEntries({
        role: 'MANAGER',
        status: 'ACTIVE',
      });
      setAvailableManagers(managers);
    } catch {
      setAvailableManagers([]);
    }
    setIsEditOpen(true);
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-16 text-slate-500 gap-2">
        <Spinner size="md" />
        <span className="text-xs">Loading employee details...</span>
      </div>
    );
  }

  if (errorState || !record) {
    const isForbidden = errorState?.status === 403;
    const isNotFound = errorState?.status === 404 || errorState?.status === 400;

    return (
      <div className="space-y-4">
        <Button
          variant="ghost"
          size="sm"
          onClick={onBack}
          leftIcon={<ArrowLeft className="w-3.5 h-3.5" />}
        >
          Back
        </Button>

        <Card className="p-8 text-center max-w-lg mx-auto space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center mx-auto">
            {isForbidden ? (
              <ShieldAlert className="w-6 h-6" />
            ) : (
              <AlertCircle className="w-6 h-6" />
            )}
          </div>
          <h2 className="text-base font-bold text-slate-900">
            {isForbidden
              ? 'Access Restricted'
              : isNotFound
              ? 'Employee Not Found'
              : 'Unable to Load Profile'}
          </h2>
          <p className="text-xs text-slate-500">
            {errorState?.message || 'The requested employee record could not be displayed.'}
          </p>
          <div className="pt-2 flex items-center justify-center gap-2">
            <Button variant="outline" size="sm" onClick={onBack}>
              Return to Previous View
            </Button>
            {!isForbidden && !isNotFound && (
              <Button variant="primary" size="sm" onClick={loadDetails}>
                Retry
              </Button>
            )}
          </div>
        </Card>
      </div>
    );
  }

  const { user, employeeProfile, projectMemberships = [], relationshipContext } = record;
  const roleInfo = getRoleBadgeProps(user.globalRole);
  const isSelf = user._id === currentUser._id;
  const isInactive = !user.isActive || employeeProfile?.employmentStatus === 'INACTIVE';

  const canEdit =
    isAdminOrHr &&
    user.globalRole !== 'ADMIN' &&
    (currentUser.globalRole === 'ADMIN' || user.globalRole !== 'HR_MANAGER');

  const isHrManager = currentUser.globalRole === 'HR_MANAGER';

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="flex items-center justify-between gap-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={onBack}
          leftIcon={<ArrowLeft className="w-3.5 h-3.5" />}
        >
          Back
        </Button>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={loadDetails}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            Refresh
          </Button>
          {isSelf && onNavigateToMyProfile && (
            <Button
              variant="outline"
              size="sm"
              onClick={onNavigateToMyProfile}
              leftIcon={<UserCircle className="w-3.5 h-3.5" />}
            >
              Edit My Profile
            </Button>
          )}
          {canEdit && (
            <Button
              variant="primary"
              size="sm"
              onClick={handleOpenEdit}
              leftIcon={<Edit3 className="w-3.5 h-3.5" />}
            >
              Manage Employee
            </Button>
          )}
        </div>
      </div>

      {/* Prominent Inactive Banner */}
      {isInactive && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 flex items-center gap-3 text-xs text-red-800">
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
          <div>
            <span className="font-bold">Inactive Employee Account:</span> This account is currently
            deactivated. Historical records remain visible for authorized viewers, and login access
            is suspended.
          </div>
        </div>
      )}

      {/* Header Card */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-card flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-4">
          <Avatar name={user.fullName} src={user.avatarUrl || undefined} size="lg" />
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-bold text-slate-900 tracking-tight">{user.fullName}</h1>
              {isSelf && (
                <span className="text-[10px] font-semibold bg-slate-100 text-slate-600 px-2 py-0.5 rounded">
                  You
                </span>
              )}
              <Badge variant={roleInfo.variant} size="sm">
                {roleInfo.label}
              </Badge>
              <Badge variant={isInactive ? 'error' : 'success'} size="sm" dot>
                {isInactive ? 'Inactive' : 'Active'}
              </Badge>
            </div>
            <p className="text-xs text-slate-500 mt-1 flex items-center gap-2 flex-wrap">
              <Mail className="w-3.5 h-3.5 text-slate-400" />
              <span>{user.email}</span>
              {employeeProfile?.employeeCode && (
                <>
                  <span className="text-slate-300">&bull;</span>
                  <span className="font-mono font-semibold text-slate-700">
                    {employeeProfile.employeeCode}
                  </span>
                </>
              )}
            </p>
          </div>
        </div>

        {/* Manager Viewer Relationship Context */}
        {relationshipContext && (
          <div className="flex flex-wrap items-center gap-1.5">
            {relationshipContext.isDirectReport && (
              <Badge variant="primary" size="sm">
                Direct Report
              </Badge>
            )}
            {relationshipContext.isProjectMember && (
              <Badge variant="success" size="sm">
                Project Member (
                {relationshipContext.managedProjects.map((p) => p.key).join(', ')})
              </Badge>
            )}
          </div>
        )}
      </div>

      {/* Details Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Core HR Information */}
        <Card className="p-6 space-y-4">
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Briefcase className="w-4 h-4 text-primary" />
            Employee Profile
          </h2>

          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between py-2 border-b border-slate-100">
              <span className="text-slate-500">Full Name</span>
              <span className="font-semibold text-slate-800">{user.fullName}</span>
            </div>

            <div className="flex items-center justify-between py-2 border-b border-slate-100">
              <span className="text-slate-500">Email</span>
              <span className="font-medium text-slate-800">{user.email}</span>
            </div>

            <div className="flex items-center justify-between py-2 border-b border-slate-100">
              <span className="text-slate-500">Employee Code</span>
              <span className="font-mono font-semibold text-slate-800">
                {employeeProfile?.employeeCode || '—'}
              </span>
            </div>

            <div className="flex items-center justify-between py-2 border-b border-slate-100">
              <span className="text-slate-500">Global Role</span>
              <Badge variant={roleInfo.variant} size="sm">
                {roleInfo.label}
              </Badge>
            </div>

            <div className="flex items-center justify-between py-2 border-b border-slate-100">
              <span className="text-slate-500">Employment Type</span>
              <span className="font-medium text-slate-800">
                {employeeProfile
                  ? EMPLOYMENT_TYPE_LABELS[employeeProfile.employmentType] ||
                    employeeProfile.employmentType
                  : '—'}
              </span>
            </div>

            <div className="flex items-center justify-between py-2 border-b border-slate-100">
              <span className="text-slate-500 flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5 text-slate-400" />
                Joining Date
              </span>
              <span className="font-medium text-slate-800">
                {employeeProfile?.joiningDate
                  ? new Date(employeeProfile.joiningDate).toLocaleDateString()
                  : 'Not specified'}
              </span>
            </div>

            <div className="flex items-center justify-between py-2">
              <span className="text-slate-500">Employment Status</span>
              <Badge variant={isInactive ? 'error' : 'success'} size="sm" dot>
                {employeeProfile?.employmentStatus || (user.isActive ? 'ACTIVE' : 'INACTIVE')}
              </Badge>
            </div>
          </div>
        </Card>

        {/* Reporting Manager & Authorized Project Context */}
        <div className="space-y-6">
          <Card className="p-6 space-y-3">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-primary" />
              Reporting Manager
            </h2>
            {employeeProfile?.reportingManager ? (
              <div
                onClick={() => {
                  if (isAdminOrHr && onNavigateToEmployee) {
                    onNavigateToEmployee(employeeProfile.reportingManager!._id);
                  }
                }}
                className={`p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 flex items-center justify-between ${
                  isAdminOrHr && onNavigateToEmployee
                    ? 'hover:border-primary/40 cursor-pointer transition-colors'
                    : ''
                }`}
              >
                <div>
                  <div className="text-xs font-bold text-slate-900">
                    {employeeProfile.reportingManager.fullName}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {employeeProfile.reportingManager.email}
                  </div>
                </div>
                <Badge
                  variant={employeeProfile.reportingManager.isActive ? 'success' : 'error'}
                  size="sm"
                  dot
                >
                  {employeeProfile.reportingManager.isActive ? 'Active' : 'Inactive'}
                </Badge>
              </div>
            ) : (
              <p className="text-xs text-slate-400">No reporting manager assigned.</p>
            )}
          </Card>

          <Card className="p-6 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <FolderKanban className="w-4 h-4 text-primary" />
                Authorized Project Memberships ({projectMemberships.length})
              </h2>
              <span className="text-[10px] text-slate-400 flex items-center gap-1">
                <ShieldCheck className="w-3 h-3" />
                Viewer-scoped
              </span>
            </div>

            {projectMemberships.length === 0 ? (
              <p className="text-xs text-slate-400">
                No visible active project memberships for your viewer scope.
              </p>
            ) : (
              <div className="space-y-2">
                {projectMemberships.map((pm) => {
                  const canOpenProject = !isHrManager && Boolean(onNavigateToProject);
                  return (
                    <div
                      key={pm.projectId}
                      onClick={() => {
                        if (canOpenProject) onNavigateToProject!(pm.projectId);
                      }}
                      className={`p-3 rounded-xl border border-slate-200 flex items-center justify-between gap-3 ${
                        canOpenProject
                          ? 'hover:border-primary/40 hover:bg-slate-50/60 cursor-pointer transition-colors'
                          : 'bg-slate-50/40'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                            {pm.key}
                          </span>
                          <span className="text-xs font-semibold text-slate-800 truncate">
                            {pm.name}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          {pm.visibility} &bull; {pm.status}
                        </div>
                      </div>
                      <Badge variant={pm.isPrimaryManager ? 'success' : 'neutral'} size="sm">
                        {pm.isPrimaryManager ? 'Primary PM' : 'Member'}
                      </Badge>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      </div>

      {canEdit && (
        <EditEmployeeModal
          isOpen={isEditOpen}
          onClose={() => setIsEditOpen(false)}
          target={record}
          currentUser={currentUser}
          availableManagers={availableManagers}
          onEmployeeUpdated={() => {
            loadDetails();
          }}
          onTriggerToast={onTriggerToast}
        />
      )}
    </div>
  );
};
