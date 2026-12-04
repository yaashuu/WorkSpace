import { apiClient } from './api';
import { GlobalRole } from '../types/auth';
import {
  EmployeeRecord,
  EmployeeDirectoryResponse,
  MyTeamResponse,
  CreateEmployeeInput,
  UpdateEmployeeInput,
  UpdateMyProfileInput,
  HrAuditLogEntry,
  EmploymentStatus,
  EmploymentType,
  ManagerRelationshipFilter,
} from '../types/employee';

interface ApiResponse<T> {
  success: boolean;
  data: T;
  timestamp: string;
}

export interface DirectoryQueryParams {
  role?: GlobalRole;
  status?: EmploymentStatus;
  employmentType?: EmploymentType;
  relationship?: ManagerRelationshipFilter;
  search?: string;
  sortBy?: 'fullName' | 'joiningDate' | 'createdAt';
  sortOrder?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}

export interface MyTeamQueryParams {
  status?: EmploymentStatus;
  employmentType?: EmploymentType;
  relationship?: ManagerRelationshipFilter;
  search?: string;
}

const buildDirectoryQueryString = (params?: DirectoryQueryParams): string => {
  const query = new URLSearchParams();
  if (params?.role) query.set('role', params.role);
  if (params?.status) query.set('status', params.status);
  if (params?.employmentType) query.set('employmentType', params.employmentType);
  if (params?.relationship) query.set('relationship', params.relationship);
  if (params?.search) query.set('search', params.search);
  if (params?.sortBy) query.set('sortBy', params.sortBy);
  if (params?.sortOrder) query.set('sortOrder', params.sortOrder);
  if (params?.page) query.set('page', String(params.page));
  if (params?.limit) query.set('limit', String(params.limit));
  return query.toString();
};

export const employeeApi = {
  async getEmployees(params?: DirectoryQueryParams): Promise<EmployeeRecord[]> {
    const qs = buildDirectoryQueryString(params);
    const res = await apiClient<ApiResponse<EmployeeDirectoryResponse>>(
      `/employees${qs ? `?${qs}` : ''}`
    );
    return res.data.employees;
  },

  async getDirectory(params?: DirectoryQueryParams): Promise<EmployeeDirectoryResponse> {
    const qs = buildDirectoryQueryString(params);
    const res = await apiClient<ApiResponse<EmployeeDirectoryResponse>>(
      `/employees${qs ? `?${qs}` : ''}`
    );
    return res.data;
  },

  async getAllDirectoryEntries(
    params?: Omit<DirectoryQueryParams, 'page' | 'limit'>
  ): Promise<EmployeeRecord[]> {
    const firstPage = await employeeApi.getDirectory({ ...params, page: 1, limit: 100 });
    if (firstPage.pagination.totalPages <= 1) {
      return firstPage.employees;
    }
    const remainingPages = await Promise.all(
      Array.from({ length: firstPage.pagination.totalPages - 1 }, (_, i) =>
        employeeApi.getDirectory({ ...params, page: i + 2, limit: 100 }).then((r) => r.employees)
      )
    );
    return [...firstPage.employees, ...remainingPages.flat()];
  },

  async getMyProfile(): Promise<EmployeeRecord> {
    const res = await apiClient<ApiResponse<EmployeeRecord>>('/employees/me');
    return res.data;
  },

  async updateMyProfile(
    input: UpdateMyProfileInput
  ): Promise<EmployeeRecord & { token?: string }> {
    const res = await apiClient<ApiResponse<EmployeeRecord & { token?: string }>>(
      '/employees/me',
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      }
    );
    return res.data;
  },

  async getMyTeam(params?: MyTeamQueryParams): Promise<EmployeeRecord[]> {
    const data = await employeeApi.getMyTeamDetails(params);
    return data.team;
  },

  async getMyTeamDetails(params?: MyTeamQueryParams): Promise<MyTeamResponse> {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.employmentType) query.set('employmentType', params.employmentType);
    if (params?.relationship) query.set('relationship', params.relationship);
    if (params?.search) query.set('search', params.search);
    const qs = query.toString();
    const res = await apiClient<ApiResponse<MyTeamResponse>>(
      `/employees/my-team${qs ? `?${qs}` : ''}`
    );
    return res.data;
  },

  async getEmployeeById(id: string): Promise<EmployeeRecord> {
    const res = await apiClient<ApiResponse<EmployeeRecord>>(`/employees/${id}`);
    return res.data;
  },

  async createEmployee(input: CreateEmployeeInput): Promise<EmployeeRecord> {
    const res = await apiClient<ApiResponse<EmployeeRecord>>('/employees', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.data;
  },

  async updateEmployee(id: string, input: UpdateEmployeeInput): Promise<EmployeeRecord> {
    const res = await apiClient<ApiResponse<EmployeeRecord>>(`/employees/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
    return res.data;
  },

  async assignReportingManager(
    id: string,
    reportingManagerId: string | null
  ): Promise<EmployeeRecord> {
    const res = await apiClient<ApiResponse<EmployeeRecord>>(
      `/employees/${id}/reporting-manager`,
      {
        method: 'PATCH',
        body: JSON.stringify({ reportingManagerId }),
      }
    );
    return res.data;
  },

  async getAuditLogs(params?: {
    page?: number;
    limit?: number;
  }): Promise<{
    auditLogs: HrAuditLogEntry[];
    pagination: { page: number; limit: number; total: number; totalPages: number };
  }> {
    const query = new URLSearchParams();
    if (params?.page) query.set('page', String(params.page));
    if (params?.limit) query.set('limit', String(params.limit));
    const qs = query.toString();
    const res = await apiClient<
      ApiResponse<{
        auditLogs: HrAuditLogEntry[];
        pagination: { page: number; limit: number; total: number; totalPages: number };
      }>
    >(`/employees/audit-logs${qs ? `?${qs}` : ''}`);
    return res.data;
  },
};
