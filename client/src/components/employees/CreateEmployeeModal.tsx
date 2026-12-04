import React, { useState, useEffect } from 'react';
import {
  UserPlus,
  Copy,
  Check,
  AlertCircle,
  ShieldAlert,
  Eye,
  EyeOff,
  RefreshCw,
  CheckCircle2,
} from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Input } from '../ui/Input';
import { Button } from '../ui/Button';
import { employeeApi } from '../../lib/employeeApi';
import { ApiClientError } from '../../lib/api';
import { GlobalRole } from '../../types/auth';
import {
  EmployeeRecord,
  EmploymentType,
  EMPLOYMENT_TYPE_LABELS,
} from '../../types/employee';

export interface CreateEmployeeModalProps {
  isOpen: boolean;
  onClose: () => void;
  actorRole: GlobalRole;
  onEmployeeCreated: (record: EmployeeRecord) => void;
  onTriggerToast: (
    type: 'success' | 'error' | 'warning' | 'info',
    title: string,
    message?: string
  ) => void;
}

type CreatableRole = 'EMPLOYEE' | 'MANAGER' | 'HR_MANAGER';

const generateStrongTempPassword = (): string => {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*';
  const all = upper + lower + digits + symbols;

  const pick = (chars: string) => chars[Math.floor(Math.random() * chars.length)];
  const required = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  const rest = Array.from({ length: 8 }, () => pick(all));
  const combined = [...required, ...rest];
  for (let i = combined.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [combined[i], combined[j]] = [combined[j], combined[i]];
  }
  return combined.join('');
};

export const CreateEmployeeModal: React.FC<CreateEmployeeModalProps> = ({
  isOpen,
  onClose,
  actorRole,
  onEmployeeCreated,
  onTriggerToast,
}) => {
  const allowedRoles: { value: CreatableRole; label: string }[] =
    actorRole === 'ADMIN'
      ? [
          { value: 'EMPLOYEE', label: 'Employee (EMPLOYEE)' },
          { value: 'MANAGER', label: 'Manager (MANAGER)' },
          { value: 'HR_MANAGER', label: 'HR Manager (HR_MANAGER)' },
        ]
      : [
          { value: 'EMPLOYEE', label: 'Employee (EMPLOYEE)' },
          { value: 'MANAGER', label: 'Manager (MANAGER)' },
        ];

  const getTodayDateInput = (): string => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [globalRole, setGlobalRole] = useState<CreatableRole>('EMPLOYEE');
  const [joiningDate, setJoiningDate] = useState<string>(() => getTodayDateInput());
  const [employmentType, setEmploymentType] = useState<EmploymentType>('FULL_TIME');
  const [temporaryPassword, setTemporaryPassword] = useState('');
  const [showPassword, setShowPassword] = useState(true);

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Ephemeral one-time credential display state (never written to storage)
  const [createdCredentials, setCreatedCredentials] = useState<{
    fullName: string;
    email: string;
    globalRole: string;
    employeeCode: string;
    temporaryPassword: string;
  } | null>(null);
  const [copiedField, setCopiedField] = useState<'email' | 'password' | 'both' | null>(null);

  const resetForm = () => {
    setFullName('');
    setEmail('');
    setGlobalRole('EMPLOYEE');
    setJoiningDate(getTodayDateInput());
    setEmploymentType('FULL_TIME');
    setTemporaryPassword('');
    setShowPassword(true);
    setFieldErrors({});
    setServerError(null);
    setCreatedCredentials(null);
    setCopiedField(null);
  };

  useEffect(() => {
    if (!isOpen) {
      resetForm();
    }
  }, [isOpen]);

  const handleClose = () => {
    resetForm();
    onClose();
  };

  const validate = (): boolean => {
    const errors: Record<string, string> = {};
    const nameTrimmed = fullName.trim();
    const emailTrimmed = email.trim();

    if (!nameTrimmed || nameTrimmed.length < 2) {
      errors.fullName = 'Full name must be at least 2 characters long';
    } else if (nameTrimmed.length > 100) {
      errors.fullName = 'Full name must be at most 100 characters long';
    }

    if (!emailTrimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrimmed)) {
      errors.email = 'Please provide a valid email address';
    }

    if (joiningDate && !/^\d{4}-\d{2}-\d{2}$/.test(joiningDate)) {
      errors.joiningDate = 'Please select a valid joining date';
    }

    if (!temporaryPassword || temporaryPassword.length < 8) {
      errors.temporaryPassword = 'Temporary password must be at least 8 characters long';
    } else if (!/[A-Za-z]/.test(temporaryPassword)) {
      errors.temporaryPassword = 'Must contain at least one letter';
    } else if (!/[0-9]/.test(temporaryPassword)) {
      errors.temporaryPassword = 'Must contain at least one number';
    } else if (!/[^A-Za-z0-9]/.test(temporaryPassword)) {
      errors.temporaryPassword = 'Must contain at least one special character';
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setServerError(null);

    if (!validate()) return;

    setIsSubmitting(true);
    const submittedPassword = temporaryPassword;
    try {
      const created = await employeeApi.createEmployee({
        fullName: fullName.trim(),
        email: email.trim().toLowerCase(),
        globalRole,
        temporaryPassword: submittedPassword,
        ...(joiningDate ? { joiningDate } : {}),
        employmentType,
      });

      setCreatedCredentials({
        fullName: created.user.fullName,
        email: created.user.email,
        globalRole: created.user.globalRole,
        employeeCode: created.employeeProfile?.employeeCode || 'N/A',
        temporaryPassword: submittedPassword,
      });
      setTemporaryPassword('');

      onTriggerToast(
        'success',
        'Employee Account Created',
        `${created.user.fullName} (${created.employeeProfile?.employeeCode || ''}) is ready for onboarding.`
      );
      onEmployeeCreated(created);
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.code === 'DUPLICATE_EMAIL') {
          setFieldErrors((prev) => ({
            ...prev,
            email: 'An account with this email already exists',
          }));
        } else if (err.code === 'VALIDATION_ERROR' && err.details) {
          const mapped: Record<string, string> = {};
          for (const [key, val] of Object.entries(err.details)) {
            mapped[key] = Array.isArray(val) ? val[0] : String(val);
          }
          setFieldErrors(mapped);
        }
        setServerError(err.message);
      } else {
        setServerError('Failed to create employee account. Please try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const copyToClipboard = async (text: string, field: 'email' | 'password' | 'both') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      onTriggerToast('warning', 'Copy Failed', 'Please copy the credentials manually.');
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={createdCredentials ? 'Employee Credentials Ready' : 'Create Employee Account'}
      description={
        createdCredentials
          ? 'Share these temporary login credentials securely with the new employee.'
          : 'Provision a new WorkSpace account with a temporary password for first-time sign-in.'
      }
      size="md"
      footer={
        createdCredentials ? (
          <Button variant="primary" onClick={handleClose}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={handleClose} disabled={isSubmitting}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={handleSubmit}
              isLoading={isSubmitting}
              leftIcon={<UserPlus className="w-4 h-4" />}
            >
              Create Account
            </Button>
          </>
        )
      }
    >
      {createdCredentials ? (
        <div className="space-y-4">
          <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl flex items-start gap-2.5 text-xs text-emerald-900">
            <CheckCircle2 className="w-4.5 h-4.5 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">
                {createdCredentials.fullName} ({createdCredentials.employeeCode}) created
              </p>
              <p className="text-[11px] text-emerald-700 mt-0.5">
                Role: <strong>{createdCredentials.globalRole}</strong> &bull; Password change
                required on first login.
              </p>
            </div>
          </div>

          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
            <div>
              <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                Email Address
              </label>
              <div className="mt-1 flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2">
                <code className="text-xs font-mono text-slate-900 truncate">
                  {createdCredentials.email}
                </code>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs shrink-0"
                  onClick={() => copyToClipboard(createdCredentials.email, 'email')}
                  leftIcon={
                    copiedField === 'email' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )
                  }
                >
                  {copiedField === 'email' ? 'Copied' : 'Copy'}
                </Button>
              </div>
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                Temporary Password
              </label>
              <div className="mt-1 flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2">
                <code className="text-xs font-mono text-slate-900 break-all">
                  {createdCredentials.temporaryPassword}
                </code>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs shrink-0"
                  onClick={() =>
                    copyToClipboard(createdCredentials.temporaryPassword, 'password')
                  }
                  leftIcon={
                    copiedField === 'password' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )
                  }
                >
                  {copiedField === 'password' ? 'Copied' : 'Copy'}
                </Button>
              </div>
            </div>

            <div className="pt-1">
              <Button
                variant="outline"
                size="sm"
                className="w-full justify-center text-xs"
                onClick={() =>
                  copyToClipboard(
                    `Email: ${createdCredentials.email}\nTemporary Password: ${createdCredentials.temporaryPassword}`,
                    'both'
                  )
                }
                leftIcon={
                  copiedField === 'both' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )
                }
              >
                {copiedField === 'both'
                  ? 'Credentials Copied to Clipboard'
                  : 'Copy Email & Temporary Password'}
              </Button>
            </div>
          </div>

          <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-xs text-amber-900">
            <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <p className="text-[11px] leading-relaxed">
              <strong>Security Notice:</strong> Share this temporary password through a secure
              channel. It is displayed only once and will not be retrievable after closing this
              dialog.
            </p>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          {serverError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2 text-xs text-red-700">
              <AlertCircle className="w-4 h-4 shrink-0 text-red-500 mt-0.5" />
              <span>{serverError}</span>
            </div>
          )}

          <Input
            label="Full Name"
            required
            placeholder="e.g. Jordan Taylor"
            value={fullName}
            onChange={(e) => {
              setFullName(e.target.value);
              if (fieldErrors.fullName) {
                setFieldErrors((prev) => ({ ...prev, fullName: '' }));
              }
            }}
            error={fieldErrors.fullName}
            disabled={isSubmitting}
          />

          <Input
            label="Work Email Address"
            type="email"
            required
            placeholder="e.g. jordan.taylor@company.com"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (fieldErrors.email) {
                setFieldErrors((prev) => ({ ...prev, email: '' }));
              }
            }}
            error={fieldErrors.email}
            disabled={isSubmitting}
          />

          <div className="w-full flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-slate-700 tracking-wide select-none">
              Global Role <span className="text-red-500">*</span>
            </label>
            <select
              value={globalRole}
              onChange={(e) => setGlobalRole(e.target.value as CreatableRole)}
              disabled={isSubmitting}
              className="w-full h-9.5 px-3 py-1.5 text-sm bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-colors cursor-pointer"
            >
              {allowedRoles.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-slate-400">
              {actorRole === 'ADMIN'
                ? 'Administrators can provision Employee, Manager, and HR Manager accounts.'
                : 'HR Managers can provision Employee and Manager accounts.'}
            </p>
          </div>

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
              onChange={(e) => {
                setJoiningDate(e.target.value);
                if (fieldErrors.joiningDate) {
                  setFieldErrors((prev) => ({ ...prev, joiningDate: '' }));
                }
              }}
              error={fieldErrors.joiningDate}
              disabled={isSubmitting}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-700 tracking-wide select-none">
                Temporary Password <span className="text-red-500">*</span>
              </label>
              <button
                type="button"
                onClick={() => {
                  setTemporaryPassword(generateStrongTempPassword());
                  setFieldErrors((prev) => ({ ...prev, temporaryPassword: '' }));
                }}
                className="text-[11px] font-semibold text-primary hover:text-primary-hover inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Generate Secure Password
              </button>
            </div>
            <div className="relative">
              <Input
                type={showPassword ? 'text' : 'password'}
                required
                placeholder="At least 8 chars, letter, number & symbol"
                value={temporaryPassword}
                onChange={(e) => {
                  setTemporaryPassword(e.target.value);
                  if (fieldErrors.temporaryPassword) {
                    setFieldErrors((prev) => ({ ...prev, temporaryPassword: '' }));
                  }
                }}
                error={fieldErrors.temporaryPassword}
                disabled={isSubmitting}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                tabIndex={-1}
                className="absolute right-3 top-[10px] text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
};
