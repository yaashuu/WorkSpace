import React, { useState } from 'react';
import {
  Lock,
  Eye,
  EyeOff,
  AlertCircle,
  ShieldAlert,
  ArrowRight,
  Layers,
  LogOut,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useRouter } from '../context/RouterContext';
import { Input } from '../components/ui/Input';
import { Button } from '../components/ui/Button';
import { ApiClientError } from '../lib/api';

export interface ChangePasswordPageProps {
  onTriggerToast?: (
    type: 'success' | 'error' | 'warning' | 'info',
    title: string,
    message?: string
  ) => void;
}

export const ChangePasswordPage: React.FC<ChangePasswordPageProps> = ({ onTriggerToast }) => {
  const { user, changePassword, logout } = useAuth();
  const { navigate } = useRouter();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  const [currentError, setCurrentError] = useState<string | null>(null);
  const [newError, setNewError] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const validate = (): boolean => {
    let valid = true;
    setCurrentError(null);
    setNewError(null);
    setConfirmError(null);
    setServerError(null);

    if (!currentPassword) {
      setCurrentError('Temporary / current password is required');
      valid = false;
    }

    if (!newPassword) {
      setNewError('New password is required');
      valid = false;
    } else if (newPassword.length < 8) {
      setNewError('Password must be at least 8 characters long');
      valid = false;
    } else if (!/[A-Za-z]/.test(newPassword)) {
      setNewError('Password must contain at least one letter');
      valid = false;
    } else if (!/[0-9]/.test(newPassword)) {
      setNewError('Password must contain at least one number');
      valid = false;
    } else if (!/[^A-Za-z0-9]/.test(newPassword)) {
      setNewError('Password must contain at least one special character');
      valid = false;
    } else if (newPassword === currentPassword) {
      setNewError('New password must be different from your temporary password');
      valid = false;
    }

    if (!confirmPassword) {
      setConfirmError('Please confirm your new password');
      valid = false;
    } else if (confirmPassword !== newPassword) {
      setConfirmError('Passwords do not match');
      valid = false;
    }

    return valid;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;

    setIsSubmitting(true);
    setServerError(null);

    try {
      await changePassword({
        currentPassword,
        newPassword,
      });

      onTriggerToast?.(
        'success',
        'Password Updated',
        'Your password has been updated. Welcome to WorkSpace!'
      );

      const pendingToken = sessionStorage.getItem('workspace_pending_invite_token');
      if (pendingToken) {
        navigate(`/invite?token=${pendingToken}`, { replace: true });
      } else {
        navigate('/dashboard', { replace: true });
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.code === 'INVALID_CURRENT_PASSWORD') {
          setCurrentError('Current temporary password is incorrect.');
          setServerError('The current password you entered is incorrect.');
        } else if (err.code === 'VALIDATION_ERROR' && err.details?.newPassword) {
          const msg = Array.isArray(err.details.newPassword)
            ? err.details.newPassword[0]
            : err.details.newPassword;
          setNewError(msg);
          setServerError(msg);
        } else {
          setServerError(err.message);
        }
      } else {
        setServerError('An unexpected error occurred. Please try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen w-full flex flex-col justify-between items-center bg-slate-50/80 px-4 py-8 sm:py-12 font-sans">
      <div className="w-full max-w-md my-auto">
        {/* Brand Header */}
        <div className="flex flex-col items-center mb-8 text-center">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-primary to-indigo-500 flex items-center justify-center text-white shadow-md shadow-primary/25">
              <Layers className="w-5 h-5" />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="font-extrabold text-xl tracking-tight text-slate-900">
                WorkSpace
              </span>
              <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-primary-100 text-primary-700">
                SaaS
              </span>
            </div>
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-2xl shadow-card p-6 sm:p-8">
          <div className="mb-5">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold mb-3">
              <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
              <span>Password Change Required</span>
            </div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
              Set your permanent password
            </h1>
            <p className="text-sm text-slate-500 mt-1.5">
              Signed in as <strong className="text-slate-700">{user?.email}</strong>. You must
              replace your temporary password before accessing WorkSpace.
            </p>
          </div>

          {serverError && (
            <div className="mb-5 p-3.5 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2.5">
              <AlertCircle className="w-4.5 h-4.5 text-red-600 shrink-0 mt-0.5" />
              <div className="text-xs text-red-800 leading-relaxed font-medium">
                {serverError}
              </div>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div className="relative">
              <Input
                label="Temporary / Current Password"
                type={showCurrent ? 'text' : 'password'}
                name="currentPassword"
                autoComplete="current-password"
                required
                placeholder="Enter temporary password"
                value={currentPassword}
                onChange={(e) => {
                  setCurrentPassword(e.target.value);
                  if (currentError) setCurrentError(null);
                }}
                error={currentError || undefined}
                leftIcon={<Lock className="w-4 h-4" />}
                disabled={isSubmitting}
              />
              <button
                type="button"
                onClick={() => setShowCurrent(!showCurrent)}
                tabIndex={-1}
                className="absolute right-3 top-[32px] text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
                aria-label={showCurrent ? 'Hide password' : 'Show password'}
              >
                {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            <div className="relative">
              <Input
                label="New Password"
                type={showNew ? 'text' : 'password'}
                name="newPassword"
                autoComplete="new-password"
                required
                placeholder="Enter new password"
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  if (newError) setNewError(null);
                }}
                error={newError || undefined}
                helperText="At least 8 chars, 1 letter, 1 number & 1 special symbol"
                leftIcon={<Lock className="w-4 h-4" />}
                disabled={isSubmitting}
              />
              <button
                type="button"
                onClick={() => setShowNew(!showNew)}
                tabIndex={-1}
                className="absolute right-3 top-[32px] text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
                aria-label={showNew ? 'Hide password' : 'Show password'}
              >
                {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            <div className="relative">
              <Input
                label="Confirm New Password"
                type={showConfirm ? 'text' : 'password'}
                name="confirmPassword"
                autoComplete="new-password"
                required
                placeholder="Re-enter new password"
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (confirmError) setConfirmError(null);
                }}
                error={confirmError || undefined}
                leftIcon={<Lock className="w-4 h-4" />}
                disabled={isSubmitting}
              />
              <button
                type="button"
                onClick={() => setShowConfirm(!showConfirm)}
                tabIndex={-1}
                className="absolute right-3 top-[32px] text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
                aria-label={showConfirm ? 'Hide password' : 'Show password'}
              >
                {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            <div className="pt-2">
              <Button
                type="submit"
                variant="primary"
                size="lg"
                className="w-full justify-center shadow-sm"
                isLoading={isSubmitting}
                rightIcon={<ArrowRight className="w-4 h-4" />}
              >
                Update Password &amp; Continue
              </Button>
            </div>
          </form>

          <div className="mt-5 pt-4 border-t border-slate-100 flex justify-center">
            <button
              type="button"
              onClick={() => {
                logout();
                navigate('/login', { replace: true });
              }}
              className="text-xs font-medium text-slate-500 hover:text-red-600 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign out and return to login</span>
            </button>
          </div>
        </div>

        <div className="mt-8 text-center text-xs text-slate-400">
          &copy; {new Date().getFullYear()} WorkSpace. Enterprise HRMS &amp; Project Management.
        </div>
      </div>
    </div>
  );
};
