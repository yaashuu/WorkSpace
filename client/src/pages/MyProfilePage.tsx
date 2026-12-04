import React, { useState, useEffect, useCallback } from 'react';
import {
  UserCircle,
  Mail,
  BadgeCheck,
  Briefcase,
  Calendar,
  ShieldCheck,
  FolderKanban,
  RefreshCw,
  AlertCircle,
  Save,
  RotateCcw,
  Lock,
} from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Avatar } from '../components/ui/Avatar';
import { Spinner } from '../components/ui/Spinner';
import { useAuth } from '../context/AuthContext';
import { employeeApi } from '../lib/employeeApi';
import { ApiClientError } from '../lib/api';
import { GlobalRole } from '../types/auth';
import { EmployeeRecord, EMPLOYMENT_TYPE_LABELS } from '../types/employee';

export interface MyProfilePageProps {
  onNavigateToProject?: (projectId: string) => void;
  onTriggerToast: (
    type: 'success' | 'error' | 'warning' | 'info',
    title: string,
    message?: string
  ) => void;
}

const getRoleLabel = (role: GlobalRole): string => {
  switch (role) {
    case 'ADMIN':
      return 'Administrator';
    case 'HR_MANAGER':
      return 'HR Manager';
    case 'MANAGER':
      return 'Manager';
    case 'EMPLOYEE':
    default:
      return 'Employee';
  }
};

export const MyProfilePage: React.FC<MyProfilePageProps> = ({
  onNavigateToProject,
  onTriggerToast,
}) => {
  const { updateCurrentUser } = useAuth();
  const [record, setRecord] = useState<EmployeeRecord | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const loadProfile = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const data = await employeeApi.getMyProfile();
      setRecord(data);
      setFullName(data.user.fullName);
      setEmail(data.user.email);
      setFormError(null);
    } catch (err) {
      setLoadError(err instanceof ApiClientError ? err.message : 'Failed to load profile');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  const isDirty =
    Boolean(record) &&
    (fullName.trim() !== record!.user.fullName ||
      email.trim().toLowerCase() !== record!.user.email.toLowerCase());

  const handleReset = () => {
    if (!record) return;
    setFullName(record.user.fullName);
    setEmail(record.user.email);
    setFormError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!record) return;

    const trimmedName = fullName.trim();
    const normalizedEmail = email.trim().toLowerCase();

    if (trimmedName.length < 2 || trimmedName.length > 100) {
      setFormError('Full name must be between 2 and 100 characters.');
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(normalizedEmail) || normalizedEmail.length > 255) {
      setFormError('Please provide a valid email address (max 255 characters).');
      return;
    }

    if (!isDirty) {
      setFormError('No changes detected.');
      return;
    }

    setIsSaving(true);
    setFormError(null);
    try {
      const payload: { fullName?: string; email?: string } = {};
      if (trimmedName !== record.user.fullName) {
        payload.fullName = trimmedName;
      }
      if (normalizedEmail !== record.user.email.toLowerCase()) {
        payload.email = normalizedEmail;
      }

      const updated = await employeeApi.updateMyProfile(payload);
      setRecord(updated);
      setFullName(updated.user.fullName);
      setEmail(updated.user.email);
      updateCurrentUser(updated.user, updated.token);
      onTriggerToast('success', 'Profile Updated', 'Your personal information has been saved.');
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : 'Failed to update profile information';
      setFormError(msg);
      onTriggerToast('error', 'Update Failed', msg);
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-16 text-slate-500 gap-2">
        <Spinner size="md" />
        <span className="text-xs">Loading your employee profile...</span>
      </div>
    );
  }

  if (loadError || !record) {
    return (
      <div className="p-6 bg-red-50 border border-red-200 rounded-xl flex items-center justify-between text-xs text-red-700">
        <div className="flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-red-500 shrink-0" />
          <span>{loadError || 'Unable to load your profile.'}</span>
        </div>
        <Button size="sm" variant="outline" onClick={loadProfile}>
          Retry
        </Button>
      </div>
    );
  }

  const { user, employeeProfile, projectMemberships = [] } = record;
  const isHrManager = user.globalRole === 'HR_MANAGER';

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-card flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-4">
          <Avatar name={user.fullName} src={user.avatarUrl || undefined} size="lg" />
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-bold text-slate-900 tracking-tight">{user.fullName}</h1>
              <Badge variant={user.isActive ? 'success' : 'error'} size="sm" dot>
                {user.isActive ? 'Active' : 'Inactive'}
              </Badge>
              <Badge variant="primary" size="sm">
                {getRoleLabel(user.globalRole)}
              </Badge>
            </div>
            <p className="text-xs text-slate-500 mt-1 flex items-center gap-2">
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

        <Button
          variant="outline"
          size="sm"
          onClick={loadProfile}
          leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
        >
          Refresh
        </Button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Editable Personal Details */}
        <Card className="p-6 lg:col-span-2">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <UserCircle className="w-4 h-4 text-primary" />
                Personal &amp; Account Information
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Update your display name and login email address. All changes are logged cleanly.
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {formError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Full Name
                </label>
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => {
                    setFullName(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  minLength={2}
                  maxLength={100}
                  required
                  className="w-full h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Email Address
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  maxLength={255}
                  required
                  className="w-full h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
              </div>
            </div>

            <div className="pt-2 flex items-center justify-between border-t border-slate-100">
              <span className="text-[11px] text-slate-400">
                Protected HR and authorization fields cannot be self-modified.
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!isDirty || isSaving}
                  onClick={handleReset}
                  leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
                >
                  Reset
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={!isDirty || isSaving}
                  isLoading={isSaving}
                  leftIcon={<Save className="w-3.5 h-3.5" />}
                >
                  Save Changes
                </Button>
              </div>
            </div>
          </form>
        </Card>

        {/* Read-Only Employment Details */}
        <Card className="p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Briefcase className="w-4 h-4 text-primary" />
              Employment Details
            </h2>
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">
              <Lock className="w-2.5 h-2.5" />
              Read-only
            </span>
          </div>

          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between py-2 border-b border-slate-100">
              <span className="text-slate-500">Employee Code</span>
              <span className="font-mono font-semibold text-slate-800">
                {employeeProfile?.employeeCode || '—'}
              </span>
            </div>

            <div className="flex items-center justify-between py-2 border-b border-slate-100">
              <span className="text-slate-500">Global Role</span>
              <span className="font-semibold text-slate-800">{getRoleLabel(user.globalRole)}</span>
            </div>

            <div className="flex items-center justify-between py-2 border-b border-slate-100">
              <span className="text-slate-500">Employment Status</span>
              <Badge
                variant={
                  user.isActive && employeeProfile?.employmentStatus !== 'INACTIVE'
                    ? 'success'
                    : 'error'
                }
                size="sm"
              >
                {employeeProfile?.employmentStatus || (user.isActive ? 'ACTIVE' : 'INACTIVE')}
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

            <div className="pt-1">
              <span className="text-slate-500 block mb-1">Reporting Manager</span>
              {employeeProfile?.reportingManager ? (
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/80">
                  <div className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <BadgeCheck className="w-3.5 h-3.5 text-emerald-600" />
                    {employeeProfile.reportingManager.fullName}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {employeeProfile.reportingManager.email}
                  </div>
                </div>
              ) : (
                <span className="text-slate-400">Unassigned</span>
              )}
            </div>
          </div>
        </Card>
      </div>

      {/* Authorized Project Memberships */}
      <Card className="p-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <FolderKanban className="w-4 h-4 text-primary" />
              My Project Assignments ({projectMemberships.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Active projects you belong to or lead in WorkSpace.
            </p>
          </div>
          <span className="text-[11px] text-slate-400 flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5" />
            Membership-scoped
          </span>
        </div>

        {projectMemberships.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-400 bg-slate-50/70 rounded-xl border border-dashed border-slate-200">
            You do not have any active project memberships yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {projectMemberships.map((pm) => (
              <div
                key={pm.projectId}
                onClick={() => {
                  if (!isHrManager && onNavigateToProject) {
                    onNavigateToProject(pm.projectId);
                  }
                }}
                className={`p-4 rounded-xl border border-slate-200 bg-white flex flex-col justify-between gap-3 ${
                  !isHrManager && onNavigateToProject
                    ? 'hover:border-primary/40 hover:shadow-xs cursor-pointer transition-all'
                    : ''
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                      {pm.key}
                    </span>
                    <h3 className="text-xs font-bold text-slate-900 mt-1.5 truncate">{pm.name}</h3>
                  </div>
                  <Badge variant={pm.isPrimaryManager ? 'success' : 'neutral'} size="sm">
                    {pm.isPrimaryManager ? 'Primary PM' : 'Member'}
                  </Badge>
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>{pm.visibility}</span>
                  <span>{pm.status}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
};
