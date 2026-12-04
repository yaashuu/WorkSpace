export type LeaveType = 'CASUAL_LEAVE' | 'SICK_LEAVE' | 'UNPAID_LEAVE';
export type LeaveDurationType = 'FULL_DAY' | 'HALF_DAY';
export type LeaveStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'WITHDRAWN';
export type LeaveApproverRole = 'MANAGER' | 'HR_MANAGER' | 'ADMIN';

export const LEAVE_TYPE_LABELS: Record<LeaveType, string> = {
  CASUAL_LEAVE: 'Casual Leave',
  SICK_LEAVE: 'Sick Leave',
  UNPAID_LEAVE: 'Unpaid Leave',
};

export const LEAVE_DURATION_LABELS: Record<LeaveDurationType, string> = {
  FULL_DAY: 'Full Day',
  HALF_DAY: 'Half Day',
};

export const LEAVE_STATUS_LABELS: Record<LeaveStatus, string> = {
  PENDING: 'Pending',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
  WITHDRAWN: 'Withdrawn',
};

export interface LeaveUserSummary {
  _id: string;
  fullName: string;
  email: string;
  avatarUrl: string | null;
  globalRole: string;
  isActive: boolean;
  employeeCode?: string | null;
}

export interface LeavePreviousDecision {
  status: 'APPROVED' | 'REJECTED';
  decidedBy: string;
  decidedByRole: LeaveApproverRole;
  decidedAt: string;
  reason: string | null;
}

export interface LeaveRequestRecord {
  _id: string;
  employeeId: string;
  employee?: LeaveUserSummary | null;
  applicantRole: 'EMPLOYEE' | 'MANAGER' | 'HR_MANAGER';
  leaveType: LeaveType;
  startDate: string;
  endDate: string;
  durationType: LeaveDurationType;
  totalLeaveDays: number;
  eligibleDates: string[];
  scheduleSnapshot: {
    timezone: string;
    workingDays: number[];
  };
  reason: string;
  status: LeaveStatus;
  assignedApproverId: string | null;
  assignedApprover?: LeaveUserSummary | null;
  assignedApproverRole: LeaveApproverRole;
  decidedByRole: LeaveApproverRole | null;
  approvedBy: string | null;
  approver?: LeaveUserSummary | null;
  approvedAt: string | null;
  rejectedBy: string | null;
  rejector?: LeaveUserSummary | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  overriddenBy: string | null;
  overrider?: LeaveUserSummary | null;
  overriddenAt: string | null;
  overrideReason: string | null;
  previousDecision: LeavePreviousDecision | null;
  cancelledBy: string | null;
  canceller?: LeaveUserSummary | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  withdrawnAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LeavePagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}
