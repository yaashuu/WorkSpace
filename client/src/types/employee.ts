import { AuthUser, GlobalRole } from './auth';

export type EmploymentStatus = 'ACTIVE' | 'INACTIVE';
export type EmploymentType = 'FULL_TIME' | 'PART_TIME' | 'CONTRACT' | 'INTERN';

export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  FULL_TIME: 'Full-Time',
  PART_TIME: 'Part-Time',
  CONTRACT: 'Contract',
  INTERN: 'Intern',
};

export interface ReportingManagerSummary {
  _id: string;
  fullName: string;
  email: string;
  avatarUrl: string | null;
  globalRole: GlobalRole;
  isActive: boolean;
}

export interface EmployeeProfile {
  _id: string;
  userId: string;
  employeeCode: string;
  reportingManagerId: string | null;
  reportingManager: ReportingManagerSummary | null;
  joiningDate: string | null;
  employmentStatus: EmploymentStatus;
  employmentType: EmploymentType;
  createdAt: string;
  updatedAt: string;
}

export interface ManagedProjectSummary {
  _id: string;
  name: string;
  key: string;
}

export interface EmployeeRelationshipContext {
  isDirectReport: boolean;
  isProjectMember: boolean;
  managedProjects: ManagedProjectSummary[];
}

export interface AuthorizedProjectMembershipSummary {
  projectId: string;
  name: string;
  key: string;
  status: string;
  visibility: string;
  isPrimaryManager: boolean;
  joinedAt: string;
}

export interface EmployeeRecord {
  user: AuthUser;
  employeeProfile: EmployeeProfile | null;
  projectMemberships?: AuthorizedProjectMembershipSummary[];
  relationshipContext?: EmployeeRelationshipContext | null;
}

export interface EmployeePagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface EmployeeDirectoryResponse {
  employees: EmployeeRecord[];
  total: number;
  pagination: EmployeePagination;
}

export interface TeamSummary {
  totalUnique: number;
  directReportsCount: number;
  projectMembersCount: number;
  bothCount: number;
}

export interface MyTeamResponse {
  team: EmployeeRecord[];
  total: number;
  summary: TeamSummary;
}

export type ManagerRelationshipFilter = 'DIRECT_REPORT' | 'PROJECT_MEMBER' | 'BOTH';

export interface UpdateMyProfileInput {
  fullName?: string;
  email?: string;
}

export interface CreateEmployeeInput {
  fullName: string;
  email: string;
  globalRole: Exclude<GlobalRole, 'ADMIN'>;
  temporaryPassword: string;
  reportingManagerId?: string | null;
  joiningDate?: string | null;
  employmentType?: EmploymentType;
}

export interface UpdateEmployeeInput {
  fullName?: string;
  globalRole?: Exclude<GlobalRole, 'ADMIN'>;
  isActive?: boolean;
  reportingManagerId?: string | null;
  joiningDate?: string | null;
  employmentType?: EmploymentType;
}

export interface HrAuditLogEntry {
  _id: string;
  actorId: string;
  actor?: {
    _id: string;
    fullName: string;
    email: string;
    globalRole: GlobalRole;
  } | null;
  targetUserId: string;
  targetUser?: {
    _id: string;
    fullName: string;
    email: string;
    globalRole: GlobalRole;
  } | null;
  action: string;
  entityType: 'USER' | 'EMPLOYEE_PROFILE';
  entityId: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}
