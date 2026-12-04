import React, { useState, useEffect } from 'react';
import { Save, AlertCircle, ShieldAlert, Info } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Input } from '../ui/Input';
import { Button } from '../ui/Button';
import { employeeApi } from '../../lib/employeeApi';
import { ApiClientError } from '../../lib/api';
import { AuthUser, GlobalRole } from '../../types/auth';
import {
  EmployeeRecord,
  EmploymentType,
  EMPLOYMENT_TYPE_LABELS,
} from '../../types/employee';

export interface EditEmployeeModalProps {
  isOpen: boolean;
  onClose: () => void;
  target: EmployeeRecord | null;
  currentUser: AuthUser;
  availableManagers: EmployeeRecord[];
  onEmployeeUpdated: (updated: EmployeeRecord) => void;
  onTriggerToast: (
    type: 'success' | 'error' | 'warning' | 'info',
    title: string,
    message?: string
  ) => void;
}

const toDateInputValue = (iso?: string | null): string => {
  if (!iso) return '';
  return iso.slice(0, 10);
};

export const EditEmployeeModal: React.FC<EditEmployeeModalProps> = ({
  isOpen,
  onClose,
  target,
  currentUser,
  availableManagers,
  onEmployeeUpdated,
  onTriggerToast,
}) => {
  const [fullName, setFullName] = useState('');
  const [globalRole, setGlobalRole] = useState<Exclude<GlobalRole, 'ADMIN'>>('EMPLOYEE');
  const [reportingManagerId, setReportingManagerId] = useState<string>('');
  const [joiningDate, setJoiningDate] = useState<string>('');
  const [employmentType, setEmploymentType] = useState<EmploymentType>('FULL_TIME');
  const [isActive, setIsActive] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen && target) {
      setFullName(target.user.fullName);
      if (target.user.globalRole !== 'ADMIN') {
        setGlobalRole(target.user.globalRole);
      }
      setReportingManagerId(target.employeeProfile?.reportingManagerId || '');
      setJoiningDate(toDateInputValue(target.employeeProfile?.joiningDate));
      setEmploymentType(target.employeeProfile?.employmentType || 'FULL_TIME');
      setIsActive(target.user.isActive);
      setError(null);
    }
  }, [isOpen, target]);

  if (!target) return null;

  const isAdmin = currentUser.globalRole === 'ADMIN';
  const isSelf = target.user._id === currentUser._id;
  const isTargetAdmin = target.user.globalRole === 'ADMIN';
  const isTargetManager = target.user.globalRole === 'MANAGER';
  const canEditRole = isAdmin && !isSelf && !isTargetAdmin;
  const canEditStatus =
    !isSelf &&
    !isTargetAdmin &&
    (isAdmin || (currentUser.globalRole === 'HR_MANAGER' && target.user.globalRole !== 'HR_MANAGER'));
  const canEditReportingManager =
    !isTargetAdmin &&
    (isAdmin || (currentUser.globalRole === 'HR_MANAGER' && target.user.globalRole !== 'HR_MANAGER'));
  const canEditProfileDetails =
    !isTargetAdmin &&
    (isAdmin || (currentUser.globalRole === 'HR_MANAGER' && target.user.globalRole !== 'HR_MANAGER'));

  const eligibleReportingManagers = availableManagers.filter(
    (m) =>
      m.user.globalRole === 'MANAGER' &&
      m.user.isActive &&
      m.user._id !== target.user._id
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setError(null);

    const trimmedName = fullName.trim();
    if (trimmedName.length < 2) {
      setError('Full name must be at least 2 characters long.');
      return;
    }

    if (joiningDate && !/^\d{4}-\d{2}-\d{2}$/.test(joiningDate)) {
      setError('Joining date must be a valid YYYY-MM-DD date.');
      return;
    }

    setIsSubmitting(true);
    try {
      const payload: Record<string, unknown> = {};
      if (trimmedName !== target.user.fullName) {
        payload.fullName = trimmedName;
      }
      if (canEditRole && globalRole !== target.user.globalRole) {
        payload.globalRole = globalRole;
      }
      if (canEditStatus && isActive !== target.user.isActive) {
        payload.isActive = isActive;
      }
      if (canEditReportingManager) {
        const nextMgr = reportingManagerId ? reportingManagerId : null;
        const currMgr = target.employeeProfile?.reportingManagerId ?? null;
        if (nextMgr !== currMgr) {
          payload.reportingManagerId = nextMgr;
        }
      }
      if (canEditProfileDetails) {
        const initialDate = toDateInputValue(target.employeeProfile?.joiningDate);
        if (joiningDate !== initialDate) {
          payload.joiningDate = joiningDate ? joiningDate : null;
        }
        const initialType = target.employeeProfile?.employmentType || 'FULL_TIME';
        if (employmentType !== initialType) {
          payload.employmentType = employmentType;
        }
      }

      if (Object.keys(payload).length === 0) {
        onClose();
        return;
      }

      const updated = await employeeApi.updateEmployee(target.user._id, payload);
      onTriggerToast(
        'success',
        'Employee Updated',
        `${updated.user.fullName}'s profile has been updated.`
      );
      onEmployeeUpdated(updated);
      onClose();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to update employee. Please try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Manage Employee"
      description={`${target.user.fullName} (${target.user.email})`}
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleSubmit}
            isLoading={isSubmitting}
            leftIcon={<Save className="w-4 h-4" />}
          >
            Save Changes
          </Button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2 text-xs text-red-700">
            <AlertCircle className="w-4 h-4 shrink-0 text-red-500 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {isTargetManager && (
          <div className="p-3 bg-blue-50/80 border border-blue-200 rounded-lg flex items-start gap-2 text-xs text-blue-900">
            <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
            <span>
              <strong>Manager Reassignment Rule:</strong> Any direct reports and managed projects
              must be reassigned before demoting or deactivating this Manager.
            </span>
          </div>
        )}

        <Input
          label="Full Name"
          required
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          disabled={isSubmitting}
        />

        {canEditRole && (
          <div className="w-full flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-slate-700 tracking-wide select-none">
              Global Role
            </label>
            <select
              value={globalRole}
              onChange={(e) => setGlobalRole(e.target.value as Exclude<GlobalRole, 'ADMIN'>)}
              disabled={isSubmitting}
              className="w-full h-9.5 px-3 py-1.5 text-sm bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-colors cursor-pointer"
            >
              <option value="EMPLOYEE">Employee (EMPLOYEE)</option>
              <option value="MANAGER">Manager (MANAGER)</option>
              <option value="HR_MANAGER">HR Manager (HR_MANAGER)</option>
            </select>
          </div>
        )}

        {canEditProfileDetails && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="w-full flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-slate-700 tracking-wide select-none">
                Employment Type
              </label>
              <select
                value={employmentType}
                onChange={(e) => setEmploymentType(e.target.value as EmploymentType)}
                disabled={isSubmitting}
                className="w-full h-9.5 px-3 py-1.5 text-sm bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-colors cursor-pointer"
              >
                {(Object.keys(EMPLOYMENT_TYPE_LABELS) as EmploymentType[]).map((type) => (
                  <option key={type} value={type}>
                    {EMPLOYMENT_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            </div>

            <Input
              label="Joining Date"
              type="date"
              value={joiningDate}
              onChange={(e) => setJoiningDate(e.target.value)}
              disabled={isSubmitting}
            />
          </div>
        )}

        {canEditReportingManager && (
          <div className="w-full flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-slate-700 tracking-wide select-none">
              Reporting Manager
            </label>
            <select
              value={reportingManagerId}
              onChange={(e) => setReportingManagerId(e.target.value)}
              disabled={isSubmitting}
              className="w-full h-9.5 px-3 py-1.5 text-sm bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-colors cursor-pointer"
            >
              <option value="">Unassigned</option>
              {eligibleReportingManagers.map((mgr) => (
                <option key={mgr.user._id} value={mgr.user._id}>
                  {mgr.user.fullName} ({mgr.user.email})
                </option>
              ))}
            </select>
            <p className="text-[11px] text-slate-400">
              Only active users with global role MANAGER can be assigned as reporting managers.
            </p>
          </div>
        )}

        {canEditStatus && (
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold text-slate-800">Account Status</div>
              <div className="text-[11px] text-slate-500">
                {isActive
                  ? 'Active accounts can sign in and access authorized resources.'
                  : 'Deactivated accounts are blocked from API and real-time socket access.'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsActive(!isActive)}
              disabled={isSubmitting}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                isActive
                  ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                  : 'bg-rose-100 text-rose-800 hover:bg-rose-200'
              }`}
            >
              {isActive ? 'Active' : 'Inactive'}
            </button>
          </div>
        )}

        {!isAdmin && target.user.globalRole === 'HR_MANAGER' && (
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg flex items-start gap-2 text-xs text-amber-800">
            <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <span>Only an Organization Administrator can modify HR Manager accounts.</span>
          </div>
        )}
      </form>
    </Modal>
  );
};
