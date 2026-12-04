import { apiClient } from './api';
import {
  LeaveApproverRole,
  LeaveDurationType,
  LeavePagination,
  LeaveRequestRecord,
  LeaveStatus,
  LeaveType,
} from '../types/leave';

interface ApiResponse<T> {
  success: boolean;
  data: T;
  timestamp: string;
}

export interface LeaveQueryParams {
  status?: LeaveStatus;
  leaveType?: LeaveType;
  employeeId?: string;
  awaitingRole?: LeaveApproverRole;
  scope?: 'ACTIONABLE' | 'ALL';
  startDate?: string;
  endDate?: string;
  search?: string;
  page?: number;
  limit?: number;
}

const buildQuery = (params?: object): string => {
  const qs = new URLSearchParams();
  if (!params) return '';
  for (const [key, val] of Object.entries(params as Record<string, unknown>)) {
    if (val !== undefined && val !== '') {
      qs.set(key, String(val));
    }
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
};

export const leaveApi = {
  async applyLeave(input: {
    leaveType: LeaveType;
    startDate: string;
    endDate: string;
    durationType: LeaveDurationType;
    reason: string;
  }): Promise<LeaveRequestRecord> {
    const res = await apiClient<ApiResponse<{ leaveRequest: LeaveRequestRecord }>>('/leave', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.data.leaveRequest;
  },

  async getMyLeaves(params?: LeaveQueryParams): Promise<{
    leaveRequests: LeaveRequestRecord[];
    pagination: LeavePagination;
  }> {
    const res = await apiClient<
      ApiResponse<{ leaveRequests: LeaveRequestRecord[]; pagination: LeavePagination }>
    >(`/leave/me${buildQuery(params)}`);
    return res.data;
  },

  async getPendingLeaves(params?: LeaveQueryParams): Promise<{
    leaveRequests: LeaveRequestRecord[];
    pagination: LeavePagination;
  }> {
    const res = await apiClient<
      ApiResponse<{ leaveRequests: LeaveRequestRecord[]; pagination: LeavePagination }>
    >(`/leave/pending${buildQuery(params)}`);
    return res.data;
  },

  async listLeaves(params?: LeaveQueryParams): Promise<{
    leaveRequests: LeaveRequestRecord[];
    pagination: LeavePagination;
  }> {
    const res = await apiClient<
      ApiResponse<{ leaveRequests: LeaveRequestRecord[]; pagination: LeavePagination }>
    >(`/leave${buildQuery(params)}`);
    return res.data;
  },

  async getLeaveById(id: string): Promise<LeaveRequestRecord> {
    const res = await apiClient<ApiResponse<{ leaveRequest: LeaveRequestRecord }>>(`/leave/${id}`);
    return res.data.leaveRequest;
  },

  async approveLeave(id: string): Promise<LeaveRequestRecord> {
    const res = await apiClient<ApiResponse<{ leaveRequest: LeaveRequestRecord }>>(
      `/leave/${id}/approve`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    );
    return res.data.leaveRequest;
  },

  async rejectLeave(id: string, rejectionReason: string): Promise<LeaveRequestRecord> {
    const res = await apiClient<ApiResponse<{ leaveRequest: LeaveRequestRecord }>>(
      `/leave/${id}/reject`,
      {
        method: 'POST',
        body: JSON.stringify({ rejectionReason }),
      }
    );
    return res.data.leaveRequest;
  },

  async overrideLeave(
    id: string,
    input: { decision: 'APPROVED' | 'REJECTED'; overrideReason: string }
  ): Promise<LeaveRequestRecord> {
    const res = await apiClient<ApiResponse<{ leaveRequest: LeaveRequestRecord }>>(
      `/leave/${id}/override`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
    return res.data.leaveRequest;
  },

  async withdrawLeave(id: string): Promise<LeaveRequestRecord> {
    const res = await apiClient<ApiResponse<{ leaveRequest: LeaveRequestRecord }>>(
      `/leave/${id}/withdraw`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    );
    return res.data.leaveRequest;
  },

  async cancelLeave(id: string, cancellationReason: string): Promise<LeaveRequestRecord> {
    const res = await apiClient<ApiResponse<{ leaveRequest: LeaveRequestRecord }>>(
      `/leave/${id}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify({ cancellationReason }),
      }
    );
    return res.data.leaveRequest;
  },
};
