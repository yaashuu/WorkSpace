import dotenv from 'dotenv';
import mongoose, { Types } from 'mongoose';
import { User, IUser, GlobalRole } from '../models/User';
import { EmployeeProfile, EmploymentType } from '../models/EmployeeProfile';
import { Attendance, AttendanceStatus, AttendanceSource } from '../models/Attendance';
import { AttendanceCorrectionRequest } from '../models/AttendanceCorrectionRequest';
import { AttendanceSettings } from '../models/AttendanceSettings';
import { CompanyHoliday } from '../models/CompanyHoliday';
import { LeaveRequest, LeaveDurationType, LeaveStatus, LeaveType } from '../models/LeaveRequest';
import { HrAuditLog, HrAuditAction, HrAuditEntityType } from '../models/HrAuditLog';
import { Project, IProject } from '../models/Project';
import { ProjectMembership } from '../models/ProjectMembership';
import { ProjectInvitation } from '../models/ProjectInvitation';
import { JoinRequest } from '../models/JoinRequest';
import { Task, TaskStatus, TaskPriority, ITask } from '../models/Task';
import { TaskComment } from '../models/TaskComment';
import { Conversation } from '../models/Conversation';
import { Message } from '../models/Message';
import { Notification, NotificationType } from '../models/Notification';
import { ActivityLog, ActivityEntityType } from '../models/ActivityLog';
import { hashPassword } from '../utils/password';
import { hashToken } from '../utils/crypto';
import {
  generateNextEmployeeCode,
  syncEmployeeCodeCounterFloor,
} from '../utils/employeeCode';
import { getOrCreateAttendanceSettings, toScheduleSnapshot } from '../services/attendanceService';
import {
  calculateAttendanceMetrics,
  DEFAULT_ATTENDANCE_TIMEZONE,
  getLocalDateString,
  getLocalDayOfWeek,
  localDateTimeToUtcDate,
} from '../utils/attendanceTime';

// ============================================================================
// Demo Configuration & Deterministic Constants (LOCAL DEVELOPMENT ONLY)
// ============================================================================
export const DEMO_PASSWORD = '1234';
export const ALLOWED_DEMO_NODE_ENV = 'development';
export const ALLOWED_DEMO_DB_NAME = 'workspace';

export const extractDemoDbNameFromUri = (uri: string): string => {
  try {
    const parsed = new URL(uri);
    return parsed.pathname.replace(/^\//, '').split('?')[0].trim();
  } catch {
    const match = uri.match(/\/([^/?]+)(?:\?|$)/);
    return match ? match[1].trim() : '';
  }
};

export const sanitizeDemoMongoUri = (uri: string): string => {
  try {
    const parsed = new URL(uri);
    if (parsed.password) {
      parsed.password = '****';
    }
    return parsed.toString();
  } catch {
    return uri.replace(/(mongodb(?:\+srv)?:\/\/[^:]+:)[^@]+(@.+)/, '$1****$2');
  }
};

/**
 * Enforces explicit NODE_ENV === 'development' allowlist.
 * Refuses production, test, staging, unset/empty, or any other value.
 */
export const assertDemoEnvironment = (): void => {
  const activeEnv = process.env.NODE_ENV;
  if (activeEnv !== ALLOWED_DEMO_NODE_ENV) {
    throw new Error(
      `DEMO_ENVIRONMENT_FORBIDDEN: Demo scripts are strictly restricted to NODE_ENV='${ALLOWED_DEMO_NODE_ENV}'. ` +
        `Refusing execution under NODE_ENV='${activeEnv ?? 'UNSET'}'.`
    );
  }
};

/**
 * Resolves and strictly validates target MongoDB URI before connecting.
 * Permits ONLY a database named exactly 'workspace' (rejects 'workspace_test' and all others).
 */
export const resolveDemoDatabaseUri = (customUri?: string): { uri: string; dbName: string } => {
  assertDemoEnvironment();

  const rawUri = (customUri !== undefined ? customUri : process.env.MONGODB_URI || '').trim();
  if (!rawUri) {
    throw new Error(
      'DEMO_DATABASE_TARGET_FORBIDDEN: Missing MONGODB_URI. Explicit connection to local "workspace" database is required.'
    );
  }

  const dbName = extractDemoDbNameFromUri(rawUri);
  if (!dbName || dbName !== ALLOWED_DEMO_DB_NAME) {
    throw new Error(
      `DEMO_DATABASE_TARGET_FORBIDDEN: Demo scripts may only connect to database "${ALLOWED_DEMO_DB_NAME}". ` +
        `Rejected target database "${dbName || 'UNKNOWN'}" (${sanitizeDemoMongoUri(rawUri)}).`
    );
  }

  return { uri: rawUri, dbName };
};

/**
 * Verifies the live connected Mongoose database handle matches 'workspace'.
 */
export const assertConnectedDemoDatabase = (
  connection: {
    readyState?: number;
    name?: string | null;
    db?: { databaseName?: string } | null;
  } = mongoose.connection
): void => {
  assertDemoEnvironment();

  if (connection.readyState !== 1) {
    throw new Error('DEMO_DATABASE_TARGET_FORBIDDEN: MongoDB connection is not active/verified.');
  }

  const actualDbName = (connection.db?.databaseName ?? '').trim();
  const connName = (connection.name ?? '').trim();

  if (actualDbName !== ALLOWED_DEMO_DB_NAME || connName !== ALLOWED_DEMO_DB_NAME) {
    throw new Error(
      `DEMO_DATABASE_TARGET_FORBIDDEN: Connected database mismatch (db="${actualDbName || 'UNKNOWN'}", conn="${connName || 'UNKNOWN'}"). ` +
        `Expected "${ALLOWED_DEMO_DB_NAME}". Aborting immediately.`
    );
  }
};

export const connectDemoDatabaseStrict = async (customUri?: string): Promise<void> => {
  const { uri } = resolveDemoDatabaseUri(customUri);

  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect().catch(() => {});
  }

  try {
    const conn = await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
    assertConnectedDemoDatabase(conn.connection);
    console.log(
      `Connected to Verified Local Demo MongoDB: ${conn.connection.host || 'localhost'}:${
        conn.connection.port || 27017
      }/${conn.connection.db?.databaseName}`
    );
  } catch (err) {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect().catch(() => {});
    }
    throw err;
  }
};

export const disconnectDemoDatabase = async (): Promise<void> => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    console.log('MongoDB connection closed.');
  }
};
export const DEMO_EMAILS = [
  'admin0@gmail.com',
  'hrmanager0@gmail.com',
  'manager0@gmail.com',
  'manager1@gmail.com',
  'employee0@gmail.com',
  'employee1@gmail.com',
  'employee2@gmail.com',
  'employee3@gmail.com',
  'employee4@gmail.com',
  'employee5@gmail.com',
] as const;

export const DEMO_PROJECT_KEYS = ['NEXUS', 'HORIZON', 'AURORA'] as const;
export const DEMO_INVITE_RAW_TOKEN = 'workspace-demo-nexus-invite-v1';

export interface EntitySeedStats {
  created: number;
  reused: number;
  skipped: number;
  conflicts: number;
  total: number;
}

export interface SeedConflict {
  entityType: string;
  identifier: string;
  reason: string;
}

export interface SeedResult {
  users: EntitySeedStats;
  employeeProfiles: EntitySeedStats;
  projects: EntitySeedStats;
  memberships: EntitySeedStats;
  invitations: EntitySeedStats;
  joinRequests: EntitySeedStats;
  tasks: EntitySeedStats & { byStatus: Record<TaskStatus, number> };
  comments: EntitySeedStats;
  conversations: EntitySeedStats;
  messages: EntitySeedStats;
  notifications: EntitySeedStats & { unread: number };
  activityLogs: EntitySeedStats;
  attendanceSettings: EntitySeedStats;
  companyHolidays: EntitySeedStats;
  attendanceRecords: EntitySeedStats;
  correctionRequests: EntitySeedStats;
  leaveRequests: EntitySeedStats;
  hrAuditLogs: EntitySeedStats;
  conflicts: SeedConflict[];
}

const initStats = (): EntitySeedStats => ({
  created: 0,
  reused: 0,
  skipped: 0,
  conflicts: 0,
  total: 0,
});

const addDays = (dateStr: string, offset: number): string => {
  const [y, m, d] = dateStr.split('-').map((v) => Number.parseInt(v, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + offset));
  return `${String(dt.getUTCFullYear()).padStart(4, '0')}-${String(
    dt.getUTCMonth() + 1
  ).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
};

const getMondayOfWeek = (dateStr: string): string => {
  const dow = getLocalDayOfWeek(dateStr); // 0=Sun..6=Sat
  const diffToMonday = dow === 0 ? -6 : 1 - dow;
  return addDays(dateStr, diffToMonday);
};

// ============================================================================
// Demo Entity Definitions
// ============================================================================
interface DemoAccountDef {
  email: string;
  fullName: string;
  globalRole: GlobalRole;
  reportingManagerEmail: string | null;
  employmentType: EmploymentType;
  joiningOffsetDays: number;
}

export const DEMO_ACCOUNTS: DemoAccountDef[] = [
  {
    email: 'admin0@gmail.com',
    fullName: 'admin0',
    globalRole: 'ADMIN',
    reportingManagerEmail: null,
    employmentType: 'FULL_TIME',
    joiningOffsetDays: -365,
  },
  {
    email: 'hrmanager0@gmail.com',
    fullName: 'hrmanager0',
    globalRole: 'HR_MANAGER',
    reportingManagerEmail: null,
    employmentType: 'FULL_TIME',
    joiningOffsetDays: -300,
  },
  {
    email: 'manager0@gmail.com',
    fullName: 'manager0',
    globalRole: 'MANAGER',
    reportingManagerEmail: null,
    employmentType: 'FULL_TIME',
    joiningOffsetDays: -260,
  },
  {
    email: 'manager1@gmail.com',
    fullName: 'manager1',
    globalRole: 'MANAGER',
    reportingManagerEmail: null,
    employmentType: 'FULL_TIME',
    joiningOffsetDays: -240,
  },
  {
    email: 'employee0@gmail.com',
    fullName: 'employee0',
    globalRole: 'EMPLOYEE',
    reportingManagerEmail: 'manager0@gmail.com',
    employmentType: 'FULL_TIME',
    joiningOffsetDays: -180,
  },
  {
    email: 'employee1@gmail.com',
    fullName: 'employee1',
    globalRole: 'EMPLOYEE',
    reportingManagerEmail: 'manager0@gmail.com',
    employmentType: 'FULL_TIME',
    joiningOffsetDays: -165,
  },
  {
    email: 'employee2@gmail.com',
    fullName: 'employee2',
    globalRole: 'EMPLOYEE',
    reportingManagerEmail: 'manager0@gmail.com',
    employmentType: 'PART_TIME',
    joiningOffsetDays: -140,
  },
  {
    email: 'employee3@gmail.com',
    fullName: 'employee3',
    globalRole: 'EMPLOYEE',
    reportingManagerEmail: 'manager1@gmail.com',
    employmentType: 'FULL_TIME',
    joiningOffsetDays: -120,
  },
  {
    email: 'employee4@gmail.com',
    fullName: 'employee4',
    globalRole: 'EMPLOYEE',
    reportingManagerEmail: 'manager1@gmail.com',
    employmentType: 'CONTRACT',
    joiningOffsetDays: -95,
  },
  {
    email: 'employee5@gmail.com',
    fullName: 'employee5',
    globalRole: 'EMPLOYEE',
    reportingManagerEmail: 'manager1@gmail.com',
    employmentType: 'INTERN',
    joiningOffsetDays: -60,
  },
];

interface DemoProjectDef {
  key: (typeof DEMO_PROJECT_KEYS)[number];
  name: string;
  description: string;
  visibility: 'PUBLIC' | 'PRIVATE';
  pmEmail: string;
  memberEmails: string[];
}

const DEMO_PROJECTS: DemoProjectDef[] = [
  {
    key: 'NEXUS',
    name: 'Nexus Core Platform',
    description:
      'Mission-critical internal authentication, distributed worker orchestration, and real-time event backbone.',
    visibility: 'PRIVATE',
    pmEmail: 'manager0@gmail.com',
    memberEmails: [
      'manager0@gmail.com',
      'employee0@gmail.com',
      'employee1@gmail.com',
      'employee2@gmail.com',
    ],
  },
  {
    key: 'HORIZON',
    name: 'Horizon Customer Portal',
    description:
      'Publicly discoverable organization portal for unified project analytics, sprint reporting, and SLA tracking.',
    visibility: 'PUBLIC',
    pmEmail: 'manager1@gmail.com',
    memberEmails: ['manager1@gmail.com', 'employee3@gmail.com', 'employee4@gmail.com'],
  },
  {
    key: 'AURORA',
    name: 'Aurora Design System',
    description:
      'Shared accessible Tailwind UI library, typography system, and cross-module design tokens.',
    visibility: 'PUBLIC',
    pmEmail: 'manager0@gmail.com',
    memberEmails: ['manager0@gmail.com', 'employee1@gmail.com', 'employee4@gmail.com'],
  },
];

interface DemoTaskDef {
  projectKey: (typeof DEMO_PROJECT_KEYS)[number];
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  preferredAssigneeEmail: string | null;
  position: number;
  dueDateIso: string | null;
}

const DEMO_TASKS: DemoTaskDef[] = [
  {
    projectKey: 'NEXUS',
    title: 'Benchmark Socket.IO room horizontal scaling',
    description: 'Measure multi-node adapter throughput and room eviction latency under load.',
    status: 'BACKLOG',
    priority: 'MEDIUM',
    preferredAssigneeEmail: 'employee0@gmail.com',
    position: 1000,
    dueDateIso: '2026-12-28T12:00:00.000Z',
  },
  {
    projectKey: 'NEXUS',
    title: 'Audit Prometheus health endpoint scrape metrics',
    description: 'Add readiness and DB ping histograms to telemetry exporter.',
    status: 'BACKLOG',
    priority: 'LOW',
    preferredAssigneeEmail: null,
    position: 2000,
    dueDateIso: null,
  },
  {
    projectKey: 'NEXUS',
    title: 'Harden optimistic lock retry handling on Kanban board',
    description: 'Surface user-friendly conflict recovery banners when version mismatches occur.',
    status: 'TODO',
    priority: 'HIGH',
    preferredAssigneeEmail: 'employee1@gmail.com',
    position: 1000,
    dueDateIso: '2026-12-18T12:00:00.000Z',
  },
  {
    projectKey: 'NEXUS',
    title: 'Implement real-time notification badge synchronization',
    description: 'Ensure header notification counts stay synchronized across active browser tabs.',
    status: 'IN_PROGRESS',
    priority: 'URGENT',
    preferredAssigneeEmail: 'employee2@gmail.com',
    position: 1000,
    dueDateIso: '2026-12-12T12:00:00.000Z',
  },
  {
    projectKey: 'NEXUS',
    title: 'Validate automated manager demotion guard integration tests',
    description: 'Verify concurrent direct-report and primary-PM reassignment safety.',
    status: 'TESTING',
    priority: 'HIGH',
    preferredAssigneeEmail: 'employee1@gmail.com',
    position: 1000,
    dueDateIso: '2026-12-10T12:00:00.000Z',
  },
  {
    projectKey: 'NEXUS',
    title: 'Bootstrap core JWT & bcrypt security baseline',
    description: 'Finalize environment schema validation, helmet headers, and auth rate limits.',
    status: 'DONE',
    priority: 'URGENT',
    preferredAssigneeEmail: 'employee0@gmail.com',
    position: 1000,
    dueDateIso: null,
  },
  {
    projectKey: 'HORIZON',
    title: 'Design sprint burndown summary widgets',
    description: 'Prepare API response contracts for project milestone completion progress.',
    status: 'BACKLOG',
    priority: 'LOW',
    preferredAssigneeEmail: null,
    position: 1000,
    dueDateIso: null,
  },
  {
    projectKey: 'HORIZON',
    title: 'Build CSV export worker for project delivery snapshots',
    description: 'Safely escape formula-prefixed spreadsheet cells on CSV exports.',
    status: 'TODO',
    priority: 'MEDIUM',
    preferredAssigneeEmail: 'employee3@gmail.com',
    position: 1000,
    dueDateIso: '2026-12-22T12:00:00.000Z',
  },
  {
    projectKey: 'HORIZON',
    title: 'Integrate employee directory scope badges on team view',
    description: 'Display distinct Direct Report vs Project Member relationship indicators.',
    status: 'IN_PROGRESS',
    priority: 'URGENT',
    preferredAssigneeEmail: 'employee4@gmail.com',
    position: 1000,
    dueDateIso: '2026-11-28T12:00:00.000Z', // Overdue sample for dashboard highlighting
  },
  {
    projectKey: 'HORIZON',
    title: 'Verify public project join-request approval pipeline',
    description: 'Test atomic join-request approval, notification delivery, and chat room join.',
    status: 'TESTING',
    priority: 'HIGH',
    preferredAssigneeEmail: 'employee3@gmail.com',
    position: 1000,
    dueDateIso: '2026-12-14T12:00:00.000Z',
  },
  {
    projectKey: 'HORIZON',
    title: 'Set up Horizon public metadata projection endpoints',
    description: 'Return strict non-member metadata summaries while hiding task boards.',
    status: 'DONE',
    priority: 'HIGH',
    preferredAssigneeEmail: 'manager1@gmail.com',
    position: 1000,
    dueDateIso: null,
  },
  {
    projectKey: 'AURORA',
    title: 'Audit timezone-aware date pickers across attendance & leave',
    description: 'Align client default date pickers with Asia/Kolkata company schedule.',
    status: 'TODO',
    priority: 'HIGH',
    preferredAssigneeEmail: 'employee1@gmail.com',
    position: 1000,
    dueDateIso: '2026-12-20T12:00:00.000Z',
  },
  {
    projectKey: 'AURORA',
    title: 'Standardize accessible modal focus & keyboard navigation',
    description: 'Ensure Escape key dismissal and accessible ARIA labeling on overlays.',
    status: 'IN_PROGRESS',
    priority: 'MEDIUM',
    preferredAssigneeEmail: 'employee4@gmail.com',
    position: 1000,
    dueDateIso: '2026-12-24T12:00:00.000Z',
  },
  {
    projectKey: 'AURORA',
    title: 'Publish badge palette variants for attendance and leave statuses',
    description: 'Finalize visual contrast for PRESENT, LATE, HALF_DAY, and ABSENT badges.',
    status: 'DONE',
    priority: 'LOW',
    preferredAssigneeEmail: 'manager0@gmail.com',
    position: 1000,
    dueDateIso: null,
  },
];

// ============================================================================
// Main Idempotent Seed Routine
// ============================================================================
export const seedDemo = async (customUri?: string): Promise<SeedResult> => {
  assertDemoEnvironment();
  resolveDemoDatabaseUri(customUri);

  console.log('================================================================');
  console.log('🌱 WorkSpace — Idempotent Demo Data Seeding (HRMS + Projects)');
  console.log('================================================================');

  const result: SeedResult = {
    users: initStats(),
    employeeProfiles: initStats(),
    projects: initStats(),
    memberships: initStats(),
    invitations: initStats(),
    joinRequests: initStats(),
    tasks: {
      ...initStats(),
      byStatus: { BACKLOG: 0, TODO: 0, IN_PROGRESS: 0, TESTING: 0, DONE: 0 },
    },
    comments: initStats(),
    conversations: initStats(),
    messages: initStats(),
    notifications: { ...initStats(), unread: 0 },
    activityLogs: initStats(),
    attendanceSettings: initStats(),
    companyHolidays: initStats(),
    attendanceRecords: initStats(),
    correctionRequests: initStats(),
    leaveRequests: initStats(),
    hrAuditLogs: initStats(),
    conflicts: [],
  };

  const recordConflict = (
    stats: EntitySeedStats,
    entityType: string,
    identifier: string,
    reason: string
  ) => {
    stats.conflicts++;
    stats.skipped++;
    result.conflicts.push({ entityType, identifier, reason });
    console.warn(`   ⚠️ [CONFLICT] ${entityType} (${identifier}): ${reason}`);
  };

  try {
    await connectDemoDatabaseStrict(customUri);
    assertConnectedDemoDatabase();

    // ------------------------------------------------------------------------
    // 1. Seed Deterministic Demo User Accounts (Conflict-Safe, Mandatory Reset)
    // ------------------------------------------------------------------------
    console.log(
      '\n👤 Seeding deterministic demo accounts (conflict-safe, mandatory first-login reset enabled)...'
    );
    const demoPasswordHash = await hashPassword(DEMO_PASSWORD);
    const userMap = new Map<string, IUser>();

    for (const def of DEMO_ACCOUNTS) {
      const existing = await User.findOne({ email: def.email });
      if (existing) {
        if (existing.globalRole !== def.globalRole) {
          recordConflict(
            result.users,
            'USER',
            def.email,
            `Existing user has globalRole '${existing.globalRole}' (expected '${def.globalRole}'). Preserved untouched.`
          );
          result.users.total++;
          continue;
        }
        // Reuse cleanly WITHOUT overwriting passwordHash, fullName, mustChangePassword, or active state
        result.users.reused++;
        result.users.total++;
        userMap.set(def.email, existing);
        console.log(`   - [REUSED] ${existing.email} (${existing.globalRole})`);
      } else {
        const createdUser = await User.create({
          email: def.email,
          passwordHash: demoPasswordHash,
          fullName: def.fullName,
          avatarUrl: null,
          globalRole: def.globalRole,
          isActive: true,
          mustChangePassword: true,
        });
        result.users.created++;
        result.users.total++;
        userMap.set(def.email, createdUser);
        console.log(`   - [CREATED] ${createdUser.email} (${createdUser.globalRole})`);
      }
    }

    const adminUser =
      userMap.get('admin0@gmail.com') ??
      (await User.findOne({ globalRole: 'ADMIN', isActive: true }));
    if (!adminUser) {
      throw new Error('No active ADMIN account available to anchor project & audit seeding.');
    }

    // ------------------------------------------------------------------------
    // 2. Seed Employee Profiles & Reporting Manager Links
    // ------------------------------------------------------------------------
    console.log('\n🪪 Seeding EmployeeProfiles & reporting manager hierarchy...');
    await syncEmployeeCodeCounterFloor();
    const fixedRefDateMs = Date.UTC(2026, 11, 1, 9, 0, 0); // Fixed baseline for joiningDate

    for (const def of DEMO_ACCOUNTS) {
      if (def.globalRole === 'ADMIN') continue;
      const usr = userMap.get(def.email);
      if (!usr) {
        result.employeeProfiles.skipped++;
        continue;
      }

      const existingProfile = await EmployeeProfile.findOne({ userId: usr._id });
      if (existingProfile) {
        result.employeeProfiles.reused++;
        result.employeeProfiles.total++;
      } else {
        const rmUser = def.reportingManagerEmail
          ? userMap.get(def.reportingManagerEmail) ?? null
          : null;
        const code = await generateNextEmployeeCode();
        await EmployeeProfile.create({
          userId: usr._id,
          employeeCode: code,
          reportingManagerId: rmUser ? rmUser._id : null,
          joiningDate: new Date(fixedRefDateMs + def.joiningOffsetDays * 86400000),
          employmentStatus: usr.isActive ? 'ACTIVE' : 'INACTIVE',
          employmentType: def.employmentType,
        });
        result.employeeProfiles.created++;
        result.employeeProfiles.total++;
      }
    }
    console.log(
      `   Created: ${result.employeeProfiles.created}, Reused: ${result.employeeProfiles.reused}, Skipped: ${result.employeeProfiles.skipped}`
    );

    // Helper: pick active employee belonging to project
    const projectMemberMap = new Map<string, IUser[]>();
    const projectMap = new Map<string, IProject>();

    // ------------------------------------------------------------------------
    // 3. Seed Projects & Memberships
    // ------------------------------------------------------------------------
    console.log('\n📁 Seeding demo projects & memberships...');
    for (const pDef of DEMO_PROJECTS) {
      const pmUser = userMap.get(pDef.pmEmail);
      if (!pmUser) {
        recordConflict(
          result.projects,
          'PROJECT',
          pDef.key,
          `Designated Primary PM '${pDef.pmEmail}' skipped due to conflict.`
        );
        continue;
      }

      const existingProj = await Project.findOne({ key: pDef.key });
      let project: IProject;
      if (existingProj) {
        if (!existingProj.primaryManagerId.equals(pmUser._id)) {
          recordConflict(
            result.projects,
            'PROJECT',
            pDef.key,
            `Project '${pDef.key}' already exists with another Primary PM. Preserved untouched.`
          );
          result.projects.total++;
          continue;
        }
        result.projects.reused++;
        result.projects.total++;
        project = existingProj;
      } else {
        project = await Project.create({
          name: pDef.name,
          key: pDef.key,
          description: pDef.description,
          visibility: pDef.visibility,
          status: 'ACTIVE',
          createdBy: adminUser._id,
          primaryManagerId: pmUser._id,
        });
        result.projects.created++;
        result.projects.total++;
      }

      projectMap.set(pDef.key, project);

      const resolvedMembers: IUser[] = [];
      for (const mEmail of pDef.memberEmails) {
        const mUser = userMap.get(mEmail);
        if (!mUser) {
          result.memberships.skipped++;
          continue;
        }
        resolvedMembers.push(mUser);

        const existingMem = await ProjectMembership.findOne({
          projectId: project._id,
          userId: mUser._id,
        });
        if (existingMem) {
          result.memberships.reused++;
        } else {
          await ProjectMembership.create({
            projectId: project._id,
            userId: mUser._id,
            role: 'MEMBER',
            status: 'ACTIVE',
            joinedAt: new Date('2026-10-01T09:00:00.000Z'),
          });
          result.memberships.created++;
        }
        result.memberships.total++;
      }
      projectMemberMap.set(pDef.key, resolvedMembers);
    }

    const nexusProj = projectMap.get('NEXUS');
    const horizonProj = projectMap.get('HORIZON');
    const auroraProj = projectMap.get('AURORA');
    const manager0 = userMap.get('manager0@gmail.com');
    const manager1 = userMap.get('manager1@gmail.com');
    const hrManager0 = userMap.get('hrmanager0@gmail.com');
    const employee1 = userMap.get('employee1@gmail.com');
    const employee2 = userMap.get('employee2@gmail.com');
    const employee3 = userMap.get('employee3@gmail.com');
    const employee4 = userMap.get('employee4@gmail.com');
    const employee5 = userMap.get('employee5@gmail.com');

    // Helper: pick preferred assignee if active member of project, otherwise another active non-PM member
    const resolveAssignee = (projectKey: string, preferredEmail: string | null): IUser | null => {
      if (!preferredEmail) return null;
      const members = projectMemberMap.get(projectKey) ?? [];
      const exact = members.find((m) => m.email === preferredEmail);
      if (exact) return exact;
      return members.find((m) => m.globalRole === 'EMPLOYEE') ?? members[0] ?? null;
    };

    // ------------------------------------------------------------------------
    // 4. Seed Tasks & Task Comments
    // ------------------------------------------------------------------------
    console.log('\n📋 Seeding Kanban tasks & comments...');
    const taskMap = new Map<string, ITask>();

    for (const tDef of DEMO_TASKS) {
      const project = projectMap.get(tDef.projectKey);
      if (!project) {
        result.tasks.skipped++;
        continue;
      }

      const pmUser =
        userMap.get(DEMO_PROJECTS.find((p) => p.key === tDef.projectKey)!.pmEmail) ?? adminUser;
      const assigneeUser = resolveAssignee(tDef.projectKey, tDef.preferredAssigneeEmail);

      let task = await Task.findOne({ projectId: project._id, title: tDef.title });
      if (task) {
        result.tasks.reused++;
      } else {
        task = await Task.create({
          projectId: project._id,
          title: tDef.title,
          description: tDef.description,
          status: tDef.status,
          priority: tDef.priority,
          assigneeId: assigneeUser ? assigneeUser._id : null,
          creatorId: pmUser._id,
          dueDate: tDef.dueDateIso ? new Date(tDef.dueDateIso) : null,
          position: tDef.position,
          version: 0,
        });
        result.tasks.created++;
      }
      result.tasks.total++;
      result.tasks.byStatus[task.status]++;
      taskMap.set(`${tDef.projectKey}:${tDef.title}`, task);
    }

    const seedComments: Array<{
      taskKey: string;
      author: IUser | undefined;
      content: string;
    }> = [
      {
        taskKey: 'NEXUS:Harden optimistic lock retry handling on Kanban board',
        author: employee1,
        content: 'Added OCC version mismatch banner on card drag transitions.',
      },
      {
        taskKey: 'NEXUS:Implement real-time notification badge synchronization',
        author: manager0,
        content: 'Verified Socket.IO user room broadcasts immediately trigger toast & header counts.',
      },
      {
        taskKey: 'HORIZON:Integrate employee directory scope badges on team view',
        author: employee4,
        content: 'Confirmed RelationshipContext displays Direct Report and Project Member distinctions.',
      },
      {
        taskKey: 'AURORA:Audit timezone-aware date pickers across attendance & leave',
        author: manager0,
        content: 'Aligned default picker dates cleanly with Asia/Kolkata timezone.',
      },
    ];

    for (const cDef of seedComments) {
      const task = taskMap.get(cDef.taskKey);
      if (!task || !cDef.author) {
        result.comments.skipped++;
        continue;
      }
      const existingComment = await TaskComment.findOne({
        taskId: task._id,
        authorId: cDef.author._id,
        content: cDef.content,
      });
      if (existingComment) {
        result.comments.reused++;
      } else {
        await TaskComment.create({
          taskId: task._id,
          projectId: task.projectId,
          authorId: cDef.author._id,
          content: cDef.content,
        });
        result.comments.created++;
      }
      result.comments.total++;
    }

    // ------------------------------------------------------------------------
    // 5. Seed Project Invitations & Join Requests
    // ------------------------------------------------------------------------
    console.log('\n✉️ Seeding project invitations & join requests...');
    if (nexusProj && manager0 && employee4) {
      const inviteHash = hashToken(DEMO_INVITE_RAW_TOKEN);
      const existingInvite = await ProjectInvitation.findOne({ tokenHash: inviteHash });
      if (existingInvite) {
        if (!existingInvite.projectId.equals(nexusProj._id)) {
          recordConflict(
            result.invitations,
            'INVITATION',
            'NEXUS-demo-invite',
            'Existing demo invitation hash references another project.'
          );
        } else {
          result.invitations.reused++;
          result.invitations.total++;
        }
      } else {
        await ProjectInvitation.create({
          projectId: nexusProj._id,
          tokenHash: inviteHash,
          invitedEmail: employee4.email,
          invitedBy: manager0._id,
          expiresAt: new Date('2027-12-31T23:59:59.000Z'),
          maxUses: 1,
          usedCount: 0,
          status: 'PENDING',
        });
        result.invitations.created++;
        result.invitations.total++;
      }
    }

    const demoJoinRequests: Array<{
      project: IProject | undefined;
      user: IUser | undefined;
      status: 'PENDING' | 'APPROVED' | 'REJECTED';
      reviewer: IUser | undefined;
      rejectionReason: string | null;
    }> = [
      {
        project: horizonProj,
        user: employee1,
        status: 'PENDING',
        reviewer: undefined,
        rejectionReason: null,
      },
      {
        project: auroraProj,
        user: employee5,
        status: 'PENDING',
        reviewer: undefined,
        rejectionReason: null,
      },
      {
        project: auroraProj,
        user: employee4,
        status: 'APPROVED',
        reviewer: manager0,
        rejectionReason: null,
      },
      {
        project: auroraProj,
        user: employee2,
        status: 'REJECTED',
        reviewer: manager0,
        rejectionReason: 'Team capacity currently full for current sprint cycle.',
      },
    ];

    for (const jrDef of demoJoinRequests) {
      if (!jrDef.project || !jrDef.user) {
        result.joinRequests.skipped++;
        continue;
      }
      const existingJr = await JoinRequest.findOne({
        projectId: jrDef.project._id,
        userId: jrDef.user._id,
        status: jrDef.status,
      });
      if (existingJr) {
        result.joinRequests.reused++;
      } else {
        await JoinRequest.create({
          projectId: jrDef.project._id,
          userId: jrDef.user._id,
          status: jrDef.status,
          reviewedBy: jrDef.reviewer ? jrDef.reviewer._id : null,
          reviewedAt: jrDef.reviewer ? new Date('2026-11-15T10:00:00.000Z') : null,
          rejectionReason: jrDef.rejectionReason,
        });
        result.joinRequests.created++;
      }
      result.joinRequests.total++;
    }

    // ------------------------------------------------------------------------
    // 6. Seed Group & Admin-PM Conversations, Messages & Notifications
    // ------------------------------------------------------------------------
    console.log('\n💬 Seeding project group chats, Admin-PM DMs & notifications...');
    for (const pDef of DEMO_PROJECTS) {
      const proj = projectMap.get(pDef.key);
      const pmUser = userMap.get(pDef.pmEmail);
      const members = projectMemberMap.get(pDef.key) ?? [];
      if (!proj || !pmUser) continue;

      const participantIds = Array.from(
        new Set([adminUser._id.toString(), pmUser._id.toString(), ...members.map((m) => m._id.toString())])
      ).map((id) => new Types.ObjectId(id));

      let conv = await Conversation.findOne({ type: 'PROJECT_GROUP', projectId: proj._id });
      if (conv) {
        result.conversations.reused++;
      } else {
        conv = await Conversation.create({
          type: 'PROJECT_GROUP',
          projectId: proj._id,
          participants: participantIds,
          lastMessageAt: new Date('2026-12-01T10:00:00.000Z'),
        });
        result.conversations.created++;
      }
      result.conversations.total++;

      const msgAuthor = resolveAssignee(pDef.key, pDef.memberEmails[1] ?? pDef.pmEmail) ?? pmUser;
      const groupMsgs = [
        {
          sender: pmUser,
          text: `Welcome to ${proj.name} (${proj.key}). Please track sprint tasks in Kanban.`,
        },
        {
          sender: msgAuthor,
          text: `Acknowledged! Reviewing priority items in ${proj.key} now.`,
        },
      ];

      for (const mItem of groupMsgs) {
        const existingMsg = await Message.findOne({
          conversationId: conv._id,
          senderId: mItem.sender._id,
          content: mItem.text,
        });
        if (existingMsg) {
          result.messages.reused++;
        } else {
          await Message.create({
            conversationId: conv._id,
            senderId: mItem.sender._id,
            content: mItem.text,
            readBy: [{ userId: mItem.sender._id, readAt: new Date('2026-12-01T10:05:00.000Z') }],
          });
          result.messages.created++;
        }
        result.messages.total++;
      }
    }

    // Admin <-> Primary Manager DMs
    for (const mgrUser of [manager0, manager1].filter((u): u is IUser => Boolean(u))) {
      let dm = await Conversation.findOne({
        type: 'ADMIN_PM_DM',
        participants: { $all: [adminUser._id, mgrUser._id], $size: 2 },
      });
      if (dm) {
        result.conversations.reused++;
      } else {
        dm = await Conversation.create({
          type: 'ADMIN_PM_DM',
          projectId: null,
          participants: [adminUser._id, mgrUser._id],
          lastMessageAt: new Date('2026-12-01T11:00:00.000Z'),
        });
        result.conversations.created++;
      }
      result.conversations.total++;

      const dmMsgs = [
        {
          sender: adminUser,
          text: `Hi ${mgrUser.fullName}, checking in on delivery readiness and staffing balance.`,
        },
        {
          sender: mgrUser,
          text: `Everything is tracking smoothly on sprint commitments and direct-report coverage.`,
        },
      ];
      for (const mItem of dmMsgs) {
        const existingMsg = await Message.findOne({
          conversationId: dm._id,
          senderId: mItem.sender._id,
          content: mItem.text,
        });
        if (existingMsg) {
          result.messages.reused++;
        } else {
          await Message.create({
            conversationId: dm._id,
            senderId: mItem.sender._id,
            content: mItem.text,
            readBy: [{ userId: mItem.sender._id, readAt: new Date('2026-12-01T11:05:00.000Z') }],
          });
          result.messages.created++;
        }
        result.messages.total++;
      }
    }

    // Notifications (all 5 types, mixed read/unread)
    const demoNotifications: Array<{
      recipient: IUser | undefined;
      type: NotificationType;
      title: string;
      body: string;
      link: string;
      isRead: boolean;
    }> = [
      {
        recipient: employee1,
        type: 'TASK_ASSIGNED',
        title: 'Task Assigned: Optimistic Lock Handling',
        body: 'manager0 assigned you "Harden optimistic lock retry handling on Kanban board" in NEXUS.',
        link: nexusProj ? `/projects/${nexusProj._id}` : '/projects',
        isRead: false,
      },
      {
        recipient: manager0,
        type: 'TASK_STATUS_CHANGED',
        title: 'Task Moved to TESTING',
        body: '"Validate automated manager demotion guard integration tests" moved to TESTING.',
        link: nexusProj ? `/projects/${nexusProj._id}` : '/projects',
        isRead: false,
      },
      {
        recipient: manager1,
        type: 'JOIN_REQUEST_CREATED',
        title: 'New Join Request on HORIZON',
        body: 'employee1 requested to join Horizon Customer Portal.',
        link: horizonProj ? `/projects/${horizonProj._id}/join-requests` : '/projects',
        isRead: false,
      },
      {
        recipient: employee4,
        type: 'JOIN_REQUEST_RESOLVED',
        title: 'Join Request Approved',
        body: 'Your request to join Aurora Design System has been approved.',
        link: auroraProj ? `/projects/${auroraProj._id}` : '/projects',
        isRead: true,
      },
      {
        recipient: employee4,
        type: 'INVITATION_RECEIVED',
        title: 'Project Invitation: NEXUS',
        body: 'You have been invited to collaborate on Nexus Core Platform.',
        link: `/invitations/accept?token=${DEMO_INVITE_RAW_TOKEN}`,
        isRead: false,
      },
    ];

    for (const nDef of demoNotifications) {
      if (!nDef.recipient) {
        result.notifications.skipped++;
        continue;
      }
      let existingN = await Notification.findOne({
        recipientId: nDef.recipient._id,
        type: nDef.type,
        title: nDef.title,
      });
      if (existingN) {
        result.notifications.reused++;
      } else {
        existingN = await Notification.create({
          recipientId: nDef.recipient._id,
          type: nDef.type,
          title: nDef.title,
          body: nDef.body,
          link: nDef.link,
          isRead: nDef.isRead,
        });
        result.notifications.created++;
      }
      result.notifications.total++;
      if (!existingN.isRead) {
        result.notifications.unread++;
      }
    }

    // ------------------------------------------------------------------------
    // 7. Seed Project Activity Logs (Strictly Project Domain)
    // ------------------------------------------------------------------------
    const activitySeedDefs: Array<{
      project: IProject | undefined;
      actor: IUser;
      action: string;
      entityType: ActivityEntityType;
      entityId: Types.ObjectId | undefined;
      metadata: Record<string, unknown>;
    }> = [
      {
        project: nexusProj,
        actor: adminUser,
        action: 'PROJECT_CREATED',
        entityType: 'PROJECT',
        entityId: nexusProj?._id,
        metadata: { key: 'NEXUS', visibility: 'PRIVATE' },
      },
      {
        project: horizonProj,
        actor: adminUser,
        action: 'PROJECT_CREATED',
        entityType: 'PROJECT',
        entityId: horizonProj?._id,
        metadata: { key: 'HORIZON', visibility: 'PUBLIC' },
      },
      {
        project: nexusProj,
        actor: manager0 ?? adminUser,
        action: 'INVITATION_CREATED',
        entityType: 'INVITATION',
        entityId: nexusProj?._id,
        metadata: { invitedEmail: 'employee4@gmail.com' },
      },
      {
        project: nexusProj,
        actor: employee1 ?? adminUser,
        action: 'TASK_MOVED',
        entityType: 'TASK',
        entityId: taskMap.get('NEXUS:Validate automated manager demotion guard integration tests')?._id,
        metadata: { toStatus: 'TESTING' },
      },
    ];

    for (const aDef of activitySeedDefs) {
      if (!aDef.project || !aDef.entityId) {
        result.activityLogs.skipped++;
        continue;
      }
      const existingAct = await ActivityLog.findOne({
        projectId: aDef.project._id,
        action: aDef.action,
        entityId: aDef.entityId,
      });
      if (existingAct) {
        result.activityLogs.reused++;
      } else {
        await ActivityLog.create({
          projectId: aDef.project._id,
          actorId: aDef.actor._id,
          action: aDef.action,
          entityType: aDef.entityType,
          entityId: aDef.entityId,
          metadata: aDef.metadata,
        });
        result.activityLogs.created++;
      }
      result.activityLogs.total++;
    }

    // ------------------------------------------------------------------------
    // 8. Seed HRMS Attendance Settings & Company Holidays
    // ------------------------------------------------------------------------
    console.log('\n⏰ Seeding HRMS Attendance Settings, Holidays, Attendance & Leave...');
    let settings = await AttendanceSettings.findOne({ key: 'DEFAULT' });
    if (settings) {
      result.attendanceSettings.reused++;
    } else {
      settings = await getOrCreateAttendanceSettings();
      result.attendanceSettings.created++;
    }
    result.attendanceSettings.total++;

    const tz = settings.timezone || DEFAULT_ATTENDANCE_TIMEZONE;
    const workingDays =
      settings.workingDays && settings.workingDays.length > 0 ? settings.workingDays : [1, 2, 3, 4, 5];
    const scheduleSnapshot = toScheduleSnapshot(settings);

    const demoHolidays = [
      {
        date: '2026-12-25',
        name: 'Christmas Day',
        description: 'Annual company-wide winter holiday.',
      },
      {
        date: '2027-01-01',
        name: 'New Year Holiday',
        description: 'New Year public holiday.',
      },
      {
        date: '2027-01-26',
        name: 'Republic Day',
        description: 'National public holiday.',
      },
    ];

    const holidayActor = hrManager0 ?? adminUser;
    for (const hDef of demoHolidays) {
      const existingHol = await CompanyHoliday.findOne({ date: hDef.date });
      if (existingHol) {
        if (existingHol.name !== hDef.name) {
          recordConflict(
            result.companyHolidays,
            'COMPANY_HOLIDAY',
            hDef.date,
            `Date ${hDef.date} already registered as holiday '${existingHol.name}'. Preserved untouched.`
          );
          result.companyHolidays.total++;
          continue;
        }
        result.companyHolidays.reused++;
        result.companyHolidays.total++;
      } else {
        await CompanyHoliday.create({
          date: hDef.date,
          name: hDef.name,
          description: hDef.description,
          createdBy: holidayActor._id,
          updatedBy: null,
        });
        result.companyHolidays.created++;
        result.companyHolidays.total++;
      }
    }

    const allHolidays = await CompanyHoliday.find({}).select('date').lean();
    const holidaySet = new Set(allHolidays.map((h) => h.date));

    // Deterministic working day windows anchored to Monday of the current week
    const todayLocal = getLocalDateString(new Date(), tz);
    const currentWeekMonday = getMondayOfWeek(todayLocal);

    const pastWorkDays: string[] = [];
    let backCursor = addDays(currentWeekMonday, -1); // Strictly previous week (<= yesterday)
    while (pastWorkDays.length < 4) {
      if (workingDays.includes(getLocalDayOfWeek(backCursor)) && !holidaySet.has(backCursor)) {
        pastWorkDays.push(backCursor);
      }
      backCursor = addDays(backCursor, -1);
    }
    pastWorkDays.reverse(); // Chronological: [past0, past1, past2, past3]

    const futureWorkDays: string[] = [];
    let fwdCursor = addDays(currentWeekMonday, 7); // Start from Monday next week (> today)
    while (futureWorkDays.length < 8) {
      if (workingDays.includes(getLocalDayOfWeek(fwdCursor)) && !holidaySet.has(fwdCursor)) {
        futureWorkDays.push(fwdCursor);
      }
      fwdCursor = addDays(fwdCursor, 1);
    }

    // ------------------------------------------------------------------------
    // 9. Seed Varied Attendance Records & Correction Requests
    // ------------------------------------------------------------------------
    const attendanceProfiles: Array<{
      user: IUser | undefined;
      dateStr: string;
      checkInHHmm: string | null;
      checkOutHHmm: string | null;
      source: AttendanceSource;
      manualRemarks?: string | null;
    }> = [
      {
        user: manager0,
        dateStr: pastWorkDays[0],
        checkInHHmm: '09:25',
        checkOutHHmm: '18:35',
        source: 'SELF_SERVICE',
      },
      {
        user: manager1,
        dateStr: pastWorkDays[0],
        checkInHHmm: '09:38',
        checkOutHHmm: '18:40',
        source: 'SELF_SERVICE',
      },
      {
        user: hrManager0,
        dateStr: pastWorkDays[1],
        checkInHHmm: '09:30',
        checkOutHHmm: '18:32',
        source: 'SELF_SERVICE',
      },
      {
        user: employee1,
        dateStr: pastWorkDays[1],
        checkInHHmm: '09:28',
        checkOutHHmm: '18:35',
        source: 'SELF_SERVICE',
      },
      {
        user: employee2,
        dateStr: pastWorkDays[1],
        checkInHHmm: '10:10', // LATE (> 09:45)
        checkOutHHmm: '18:50',
        source: 'SELF_SERVICE',
      },
      {
        user: employee3,
        dateStr: pastWorkDays[2],
        checkInHHmm: '09:35', // HALF_DAY (< 50% duration)
        checkOutHHmm: '13:15',
        source: 'SELF_SERVICE',
      },
      {
        user: employee4,
        dateStr: pastWorkDays[2],
        checkInHHmm: null, // AUTO_ABSENT
        checkOutHHmm: null,
        source: 'AUTO_ABSENT',
      },
      {
        user: employee5,
        dateStr: pastWorkDays[3],
        checkInHHmm: '09:40', // INCOMPLETE (missing checkout)
        checkOutHHmm: null,
        source: 'SELF_SERVICE',
      },
      {
        user: employee1,
        dateStr: pastWorkDays[3],
        checkInHHmm: '09:30',
        checkOutHHmm: '18:30',
        source: 'CORRECTION_REQUEST',
        manualRemarks: 'Approved attendance correction request',
      },
    ];

    const attendanceMap = new Map<string, Types.ObjectId>();
    for (const aDef of attendanceProfiles) {
      if (!aDef.user) {
        result.attendanceRecords.skipped++;
        continue;
      }

      let attDoc = await Attendance.findOne({
        employeeId: aDef.user._id,
        attendanceDate: aDef.dateStr,
      });

      if (attDoc) {
        result.attendanceRecords.reused++;
      } else {
        const checkInTime = aDef.checkInHHmm
          ? localDateTimeToUtcDate(aDef.dateStr, tz, aDef.checkInHHmm, 0)
          : null;
        const checkOutTime = aDef.checkOutHHmm
          ? localDateTimeToUtcDate(aDef.dateStr, tz, aDef.checkOutHHmm, 0)
          : null;
        const metrics = calculateAttendanceMetrics({
          attendanceDate: aDef.dateStr,
          checkInTime,
          checkOutTime,
          schedule: scheduleSnapshot,
        });
        attDoc = await Attendance.create({
          employeeId: aDef.user._id,
          attendanceDate: aDef.dateStr,
          checkInTime,
          checkOutTime,
          workingDurationMinutes: metrics.workingDurationMinutes,
          status: metrics.status as AttendanceStatus,
          isLate: metrics.isLate,
          isHalfDay: metrics.isHalfDay,
          isIncomplete: metrics.isIncomplete,
          source: aDef.source,
          isManuallyCorrected: aDef.source === 'CORRECTION_REQUEST',
          manualRemarks: aDef.manualRemarks ?? null,
          correctedBy: aDef.source === 'CORRECTION_REQUEST' ? holidayActor._id : null,
          correctedAt: aDef.source === 'CORRECTION_REQUEST' ? new Date() : null,
          scheduleSnapshot,
        });
        result.attendanceRecords.created++;
      }
      result.attendanceRecords.total++;
      attendanceMap.set(`${aDef.user.email}:${aDef.dateStr}`, attDoc._id);
    }

    // Seed Attendance Correction Requests (PENDING, APPROVED, REJECTED)
    const correctionDefs = [
      {
        user: employee5,
        attendanceDate: pastWorkDays[3],
        requestType: 'MISSED_CHECK_OUT' as const,
        checkInHHmm: null,
        checkOutHHmm: '18:30',
        reason: 'System session timed out before punching out on Thursday evening.',
        status: 'PENDING' as const,
        reviewRemarks: null,
      },
      {
        user: employee1,
        attendanceDate: pastWorkDays[3],
        requestType: 'WRONG_TIMESTAMPS' as const,
        checkInHHmm: '09:30',
        checkOutHHmm: '18:30',
        reason: 'Badge reader delay corrected by HR verification.',
        status: 'APPROVED' as const,
        reviewRemarks: 'Verified building entry log.',
      },
      {
        user: employee2,
        attendanceDate: pastWorkDays[1],
        requestType: 'WRONG_TIMESTAMPS' as const,
        checkInHHmm: '09:30',
        checkOutHHmm: '18:50',
        reason: 'Requesting grace waiver for morning transit delay.',
        status: 'REJECTED' as const,
        reviewRemarks: 'Check-in occurred after the 15-minute grace window.',
      },
    ];

    for (const cDef of correctionDefs) {
      if (!cDef.user) {
        result.correctionRequests.skipped++;
        continue;
      }
      const existingCorr = await AttendanceCorrectionRequest.findOne({
        employeeId: cDef.user._id,
        attendanceDate: cDef.attendanceDate,
        requestType: cDef.requestType,
      });
      if (existingCorr) {
        result.correctionRequests.reused++;
      } else {
        const linkedAttId = attendanceMap.get(`${cDef.user.email}:${cDef.attendanceDate}`) ?? null;
        await AttendanceCorrectionRequest.create({
          employeeId: cDef.user._id,
          attendanceId: linkedAttId,
          attendanceDate: cDef.attendanceDate,
          requestType: cDef.requestType,
          requestedCheckInTime: cDef.checkInHHmm
            ? localDateTimeToUtcDate(cDef.attendanceDate, tz, cDef.checkInHHmm, 0)
            : null,
          requestedCheckOutTime: cDef.checkOutHHmm
            ? localDateTimeToUtcDate(cDef.attendanceDate, tz, cDef.checkOutHHmm, 0)
            : null,
          reason: cDef.reason,
          status: cDef.status,
          reviewedBy: cDef.status === 'PENDING' ? null : holidayActor._id,
          reviewedAt: cDef.status === 'PENDING' ? null : new Date('2026-12-01T14:00:00.000Z'),
          reviewRemarks: cDef.reviewRemarks,
        });
        result.correctionRequests.created++;
      }
      result.correctionRequests.total++;
    }

    // ------------------------------------------------------------------------
    // 10. Seed Leave Requests (Covering Types, Durations, Statuses & Routing)
    // ------------------------------------------------------------------------
    const leaveDefs: Array<{
      user: IUser | undefined;
      applicantRole: 'EMPLOYEE' | 'MANAGER' | 'HR_MANAGER';
      leaveType: LeaveType;
      startDate: string;
      endDate: string;
      durationType: LeaveDurationType;
      eligibleDates: string[];
      reason: string;
      status: LeaveStatus;
      approver: IUser | null | undefined;
      approverRole: 'MANAGER' | 'HR_MANAGER' | 'ADMIN';
      rejectionReason?: string | null;
      cancellationReason?: string | null;
      overrideReason?: string | null;
      wasOverridden?: boolean;
    }> = [
      {
        user: employee1,
        applicantRole: 'EMPLOYEE',
        leaveType: 'CASUAL_LEAVE',
        startDate: futureWorkDays[0],
        endDate: futureWorkDays[1],
        durationType: 'FULL_DAY',
        eligibleDates: [futureWorkDays[0], futureWorkDays[1]],
        reason: 'Planned family commitment out of station.',
        status: 'PENDING',
        approver: manager0 ?? null,
        approverRole: manager0 ? 'MANAGER' : 'HR_MANAGER',
      },
      {
        user: employee4,
        applicantRole: 'EMPLOYEE',
        leaveType: 'SICK_LEAVE',
        startDate: futureWorkDays[2],
        endDate: futureWorkDays[2],
        durationType: 'HALF_DAY',
        eligibleDates: [futureWorkDays[2]],
        reason: 'Morning dental consultation and follow-up.',
        status: 'PENDING',
        approver: manager1 ?? null,
        approverRole: manager1 ? 'MANAGER' : 'HR_MANAGER',
      },
      {
        user: employee2,
        applicantRole: 'EMPLOYEE',
        leaveType: 'CASUAL_LEAVE',
        startDate: futureWorkDays[3],
        endDate: futureWorkDays[3],
        durationType: 'FULL_DAY',
        eligibleDates: [futureWorkDays[3]],
        reason: 'Personal errand approved by reporting manager.',
        status: 'APPROVED',
        approver: manager0 ?? null,
        approverRole: manager0 ? 'MANAGER' : 'HR_MANAGER',
      },
      {
        user: employee3,
        applicantRole: 'EMPLOYEE',
        leaveType: 'UNPAID_LEAVE',
        startDate: futureWorkDays[4],
        endDate: futureWorkDays[4],
        durationType: 'FULL_DAY',
        eligibleDates: [futureWorkDays[4]],
        reason: 'Unplanned personal travel request during release freeze.',
        status: 'REJECTED',
        approver: manager1 ?? null,
        approverRole: manager1 ? 'MANAGER' : 'HR_MANAGER',
        rejectionReason: 'Conflicts with Horizon release stabilization window.',
      },
      {
        user: employee2,
        applicantRole: 'EMPLOYEE',
        leaveType: 'CASUAL_LEAVE',
        startDate: futureWorkDays[5],
        endDate: futureWorkDays[5],
        durationType: 'FULL_DAY',
        eligibleDates: [futureWorkDays[5]],
        reason: 'Tentative appointment later rescheduled by employee.',
        status: 'WITHDRAWN',
        approver: manager0 ?? null,
        approverRole: manager0 ? 'MANAGER' : 'HR_MANAGER',
      },
      {
        user: employee5,
        applicantRole: 'EMPLOYEE',
        leaveType: 'SICK_LEAVE',
        startDate: futureWorkDays[6],
        endDate: futureWorkDays[6],
        durationType: 'FULL_DAY',
        eligibleDates: [futureWorkDays[6]],
        reason: 'Short rest leave subsequently cancelled before leave date.',
        status: 'CANCELLED',
        approver: manager1 ?? null,
        approverRole: manager1 ? 'MANAGER' : 'HR_MANAGER',
        cancellationReason: 'Employee recovered early and opted to work normally.',
      },
      {
        user: manager0,
        applicantRole: 'MANAGER',
        leaveType: 'CASUAL_LEAVE',
        startDate: futureWorkDays[7],
        endDate: futureWorkDays[7],
        durationType: 'FULL_DAY',
        eligibleDates: [futureWorkDays[7]],
        reason: 'Conference attendance override demonstration record.',
        status: 'REJECTED',
        approver: hrManager0 ?? adminUser,
        approverRole: hrManager0 ? 'HR_MANAGER' : 'ADMIN',
        wasOverridden: true,
        overrideReason: 'Rescheduled due to overlapping sprint review milestone.',
      },
    ];

    const leaveIdsForAudit: { id: Types.ObjectId; action: HrAuditAction; targetUserId: Types.ObjectId; actorId: Types.ObjectId }[] = [];

    const collectLeaveAuditSeed = (
      leaveId: Types.ObjectId,
      lDef: (typeof leaveDefs)[number]
    ): void => {
      if (!lDef.user) return;
      if (lDef.status === 'APPROVED') {
        leaveIdsForAudit.push({
          id: leaveId,
          action: 'LEAVE_REQUEST_APPROVED',
          targetUserId: lDef.user._id,
          actorId: (lDef.approver ?? adminUser)._id,
        });
      } else if (lDef.wasOverridden) {
        leaveIdsForAudit.push({
          id: leaveId,
          action: 'LEAVE_DECISION_OVERRIDDEN',
          targetUserId: lDef.user._id,
          actorId: (hrManager0 ?? adminUser)._id,
        });
      } else if (lDef.status === 'CANCELLED') {
        leaveIdsForAudit.push({
          id: leaveId,
          action: 'LEAVE_APPROVED_CANCELLED',
          targetUserId: lDef.user._id,
          actorId: (hrManager0 ?? adminUser)._id,
        });
      }
    };

    for (const lDef of leaveDefs) {
      if (!lDef.user) {
        result.leaveRequests.skipped++;
        continue;
      }

      const existingLeave = await LeaveRequest.findOne({
        employeeId: lDef.user._id,
        startDate: lDef.startDate,
        endDate: lDef.endDate,
        leaveType: lDef.leaveType,
        status: lDef.status,
      });

      if (existingLeave) {
        result.leaveRequests.reused++;
        result.leaveRequests.total++;
        collectLeaveAuditSeed(existingLeave._id, lDef);
        continue;
      }

      const isActive = lDef.status === 'PENDING' || lDef.status === 'APPROVED';
      if (isActive) {
        const overlappingActive = await LeaveRequest.findOne({
          employeeId: lDef.user._id,
          isActiveOverlap: true,
          eligibleDates: { $in: lDef.eligibleDates },
        });
        if (overlappingActive) {
          recordConflict(
            result.leaveRequests,
            'LEAVE_REQUEST',
            `${lDef.user.email}:${lDef.startDate}`,
            'Employee already has an active leave overlapping these dates. Preserved untouched.'
          );
          continue;
        }
      }

      const leaveDoc = await LeaveRequest.create({
        employeeId: lDef.user._id,
        applicantRole: lDef.applicantRole,
        leaveType: lDef.leaveType,
        startDate: lDef.startDate,
        endDate: lDef.endDate,
        durationType: lDef.durationType,
        totalLeaveDays: lDef.durationType === 'HALF_DAY' ? 0.5 : lDef.eligibleDates.length,
        eligibleDates: lDef.eligibleDates,
        scheduleSnapshot: { timezone: tz, workingDays },
        reason: lDef.reason,
        status: lDef.status,
        isActiveOverlap: isActive,
        assignedApproverId: lDef.approver ? lDef.approver._id : null,
        assignedApproverRole: lDef.approverRole,
        decidedByRole: lDef.status === 'PENDING' || lDef.status === 'WITHDRAWN' ? null : lDef.approverRole,
        approvedBy:
          lDef.status === 'APPROVED' || lDef.status === 'CANCELLED'
            ? (lDef.approver ?? adminUser)._id
            : null,
        approvedAt:
          lDef.status === 'APPROVED' || lDef.status === 'CANCELLED'
            ? new Date('2026-12-01T12:00:00.000Z')
            : null,
        rejectedBy: lDef.status === 'REJECTED' ? (lDef.approver ?? adminUser)._id : null,
        rejectedAt: lDef.status === 'REJECTED' ? new Date('2026-12-01T13:00:00.000Z') : null,
        rejectionReason: lDef.rejectionReason ?? null,
        overriddenBy: lDef.wasOverridden ? (hrManager0 ?? adminUser)._id : null,
        overriddenAt: lDef.wasOverridden ? new Date('2026-12-01T15:00:00.000Z') : null,
        overrideReason: lDef.overrideReason ?? null,
        previousDecision: lDef.wasOverridden
          ? {
              status: 'APPROVED',
              decidedBy: adminUser._id,
              decidedByRole: 'ADMIN',
              decidedAt: new Date('2026-12-01T11:00:00.000Z'),
              reason: null,
            }
          : null,
        cancelledBy: lDef.status === 'CANCELLED' ? (hrManager0 ?? adminUser)._id : null,
        cancelledAt: lDef.status === 'CANCELLED' ? new Date('2026-12-01T16:00:00.000Z') : null,
        cancellationReason: lDef.cancellationReason ?? null,
        withdrawnAt: lDef.status === 'WITHDRAWN' ? new Date('2026-12-01T10:30:00.000Z') : null,
      });

      result.leaveRequests.created++;
      result.leaveRequests.total++;
      collectLeaveAuditSeed(leaveDoc._id, lDef);
    }

    // ------------------------------------------------------------------------
    // 11. Seed HR Audit Logs (Strictly HRMS Domain, No Secrets)
    // ------------------------------------------------------------------------
    const hrAuditSeeds: Array<{
      actorId: Types.ObjectId;
      targetUserId: Types.ObjectId;
      action: HrAuditAction;
      entityType: HrAuditEntityType;
      entityId: Types.ObjectId;
      metadata: Record<string, unknown>;
    }> = [];

    if (hrManager0) {
      hrAuditSeeds.push({
        actorId: adminUser._id,
        targetUserId: hrManager0._id,
        action: 'EMPLOYEE_ACCOUNT_CREATED',
        entityType: 'USER',
        entityId: hrManager0._id,
        metadata: { email: hrManager0.email, globalRole: hrManager0.globalRole },
      });
    }
    if (employee1 && manager0) {
      hrAuditSeeds.push({
        actorId: holidayActor._id,
        targetUserId: employee1._id,
        action: 'REPORTING_MANAGER_ASSIGNED',
        entityType: 'EMPLOYEE_PROFILE',
        entityId: employee1._id,
        metadata: { reportingManagerEmail: manager0.email },
      });
    }
    for (const item of leaveIdsForAudit) {
      hrAuditSeeds.push({
        actorId: item.actorId,
        targetUserId: item.targetUserId,
        action: item.action,
        entityType: 'LEAVE_REQUEST',
        entityId: item.id,
        metadata: { source: 'DEMO_SEED' },
      });
    }

    for (const hAudit of hrAuditSeeds) {
      const existingLog = await HrAuditLog.findOne({
        actorId: hAudit.actorId,
        targetUserId: hAudit.targetUserId,
        action: hAudit.action,
        entityId: hAudit.entityId,
      });
      if (existingLog) {
        result.hrAuditLogs.reused++;
      } else {
        await HrAuditLog.create(hAudit);
        result.hrAuditLogs.created++;
      }
      result.hrAuditLogs.total++;
    }

    // ------------------------------------------------------------------------
    // Print Deterministic Summary Report
    // ------------------------------------------------------------------------
    console.log('\n================================================================');
    console.log('✅ Demo Data Seeding Summary');
    console.log('================================================================');
    const summaryRows: Array<[string, EntitySeedStats]> = [
      ['Users', result.users],
      ['Employee Profiles', result.employeeProfiles],
      ['Projects', result.projects],
      ['Memberships', result.memberships],
      ['Project Invitations', result.invitations],
      ['Join Requests', result.joinRequests],
      ['Kanban Tasks', result.tasks],
      ['Task Comments', result.comments],
      ['Conversations', result.conversations],
      ['Messages', result.messages],
      ['Notifications', result.notifications],
      ['Activity Logs', result.activityLogs],
      ['Attendance Settings', result.attendanceSettings],
      ['Company Holidays', result.companyHolidays],
      ['Attendance Records', result.attendanceRecords],
      ['Correction Requests', result.correctionRequests],
      ['Leave Requests', result.leaveRequests],
      ['HR Audit Logs', result.hrAuditLogs],
    ];

    for (const [label, st] of summaryRows) {
      console.log(
        `  ${label.padEnd(22)}: total=${String(st.total).padStart(2)} | created=${st.created} | reused=${st.reused} | skipped=${st.skipped} | conflicts=${st.conflicts}`
      );
    }

    if (result.conflicts.length > 0) {
      console.log('\n⚠️ Conflict Report (Preserved Unrelated/User-Modified Records):');
      for (const c of result.conflicts) {
        console.log(`  - [${c.entityType}] ${c.identifier}: ${c.reason}`);
      }
    } else {
      console.log('\n✔ Conflicts Detected: 0');
    }

    console.log('\nℹ️ Local-Only Demo Accounts Summary (DO NOT USE IN PRODUCTION):');
    console.log('   Newly created accounts enforce mandatory first-login password change.');
    console.log('   Accounts: admin0@gmail.com, hrmanager0@gmail.com, manager0@gmail.com, manager1@gmail.com, employee0..5@gmail.com');
    console.log('   Consult docs/DEMO_DATA_GUIDE.md for local demonstration instructions.');
    console.log('================================================================\n');

    return result;
  } catch (error) {
    console.error('❌ Demo seed script failed:', (error as Error).message);
    throw error;
  } finally {
    if (require.main === module) {
      await disconnectDemoDatabase().catch(() => {});
    }
  }
};

if (require.main === module) {
  dotenv.config();
  seedDemo()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('❌ Demo seed aborted:', (err as Error).message);
      process.exit(1);
    });
}
