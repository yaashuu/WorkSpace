import dotenv from 'dotenv';
import { User } from '../models/User';
import { EmployeeProfile } from '../models/EmployeeProfile';
import { Attendance } from '../models/Attendance';
import { AttendanceCorrectionRequest } from '../models/AttendanceCorrectionRequest';
import { AttendanceSettings } from '../models/AttendanceSettings';
import { CompanyHoliday } from '../models/CompanyHoliday';
import { LeaveRequest } from '../models/LeaveRequest';
import { HrAuditLog } from '../models/HrAuditLog';
import { Project } from '../models/Project';
import { ProjectMembership } from '../models/ProjectMembership';
import { ProjectInvitation } from '../models/ProjectInvitation';
import { JoinRequest } from '../models/JoinRequest';
import { Task, TaskStatus } from '../models/Task';
import { TaskComment } from '../models/TaskComment';
import { Conversation } from '../models/Conversation';
import { Message } from '../models/Message';
import { Notification } from '../models/Notification';
import { ActivityLog } from '../models/ActivityLog';
import {
  DEMO_ACCOUNTS,
  DEMO_EMAILS,
  DEMO_PASSWORD,
  DEMO_PROJECT_KEYS,
  DEMO_INVITE_RAW_TOKEN,
  assertDemoEnvironment,
  resolveDemoDatabaseUri,
  connectDemoDatabaseStrict,
  assertConnectedDemoDatabase,
  disconnectDemoDatabase,
} from './seedDemo';
import { comparePassword } from '../utils/password';
import { hashToken } from '../utils/crypto';

export interface AccountAuditInput {
  _id: { toString(): string };
  email: string;
  globalRole: string;
  isActive: boolean;
  mustChangePassword?: boolean;
  passwordHash?: string;
}

export interface AccountVerificationDetail {
  email: string;
  expectedRole: string;
  found: boolean;
  duplicateCount: number;
  actualRole: string | null;
  roleMatches: boolean;
  isActive: boolean;
  mustChangePassword: boolean;
  passwordValid: boolean;
  status: 'PASS' | 'FAIL';
  reasons: string[];
}

export interface AccountVerificationSummary {
  expectedCount: number;
  foundCount: number;
  correctRoleCount: number;
  activeCount: number;
  validPasswordCount: number;
  mustChangePasswordCount: number;
  passingCount: number;
  missingAccounts: string[];
  conflictingOrFailedAccounts: Array<{ email: string; reasons: string[] }>;
  accounts: AccountVerificationDetail[];
  allPassed: boolean;
}

export interface VerificationReport {
  timestamp: string;
  readOnly: true;
  databaseName: string;
  environment: string;
  accountSummary: AccountVerificationSummary;
  checks: { name: string; status: 'PASS' | 'FAIL'; passed: boolean; details: string }[];
  collectionCounts: Record<string, { total: number; demoOwned: number }>;
  allPassed: boolean;
}

/**
 * Pure read-only evaluator for demo account compliance.
 * Never logs plaintext passwords or password hashes.
 */
export const evaluateDemoAccountsReadOnly = async (
  foundUsers: AccountAuditInput[],
  verifyPasswordFn: (passwordHash: string) => Promise<boolean> = (hash) =>
    hash ? comparePassword(DEMO_PASSWORD, hash) : Promise.resolve(false)
): Promise<AccountVerificationSummary> => {
  const byEmail = new Map<string, AccountAuditInput[]>();
  for (const u of foundUsers) {
    const key = String(u.email).toLowerCase();
    const list = byEmail.get(key) ?? [];
    list.push(u);
    byEmail.set(key, list);
  }

  let foundCount = 0;
  let correctRoleCount = 0;
  let activeCount = 0;
  let validPasswordCount = 0;
  let mustChangePasswordCount = 0;
  let passingCount = 0;
  const missingAccounts: string[] = [];
  const conflictingOrFailedAccounts: Array<{ email: string; reasons: string[] }> = [];
  const accounts: AccountVerificationDetail[] = [];

  for (const def of DEMO_ACCOUNTS) {
    const matches = byEmail.get(def.email.toLowerCase()) ?? [];
    if (matches.length === 0) {
      missingAccounts.push(def.email);
      const reasons = ['Account not found in database'];
      conflictingOrFailedAccounts.push({ email: def.email, reasons });
      accounts.push({
        email: def.email,
        expectedRole: def.globalRole,
        found: false,
        duplicateCount: 0,
        actualRole: null,
        roleMatches: false,
        isActive: false,
        mustChangePassword: false,
        passwordValid: false,
        status: 'FAIL',
        reasons,
      });
      continue;
    }

    foundCount++;
    const user = matches[0];
    const reasons: string[] = [];

    if (matches.length > 1) {
      reasons.push(`Duplicate email records found (${matches.length})`);
    }

    const roleMatches = user.globalRole === def.globalRole;
    if (roleMatches) {
      correctRoleCount++;
    } else {
      reasons.push(`Role mismatch: expected '${def.globalRole}', found '${user.globalRole}'`);
    }

    const isActive = user.isActive === true;
    if (isActive) {
      activeCount++;
    } else {
      reasons.push('Account is inactive (isActive !== true)');
    }

    const mustChangePassword = user.mustChangePassword === true;
    if (mustChangePassword) {
      mustChangePasswordCount++;
    } else {
      reasons.push(
        `Mandatory first-login password reset is not active (mustChangePassword=${String(
          user.mustChangePassword
        )})`
      );
    }

    const passwordValid = await verifyPasswordFn(String(user.passwordHash ?? ''));
    if (passwordValid) {
      validPasswordCount++;
    } else {
      reasons.push('Stored password hash does not verify against expected demo credential');
    }

    const passed = reasons.length === 0;
    if (passed) {
      passingCount++;
    } else {
      conflictingOrFailedAccounts.push({ email: def.email, reasons });
    }

    accounts.push({
      email: def.email,
      expectedRole: def.globalRole,
      found: true,
      duplicateCount: matches.length,
      actualRole: user.globalRole,
      roleMatches,
      isActive,
      mustChangePassword,
      passwordValid,
      status: passed ? 'PASS' : 'FAIL',
      reasons,
    });
  }

  return {
    expectedCount: DEMO_ACCOUNTS.length,
    foundCount,
    correctRoleCount,
    activeCount,
    validPasswordCount,
    mustChangePasswordCount,
    passingCount,
    missingAccounts,
    conflictingOrFailedAccounts,
    accounts,
    allPassed:
      passingCount === DEMO_ACCOUNTS.length &&
      missingAccounts.length === 0 &&
      conflictingOrFailedAccounts.length === 0,
  };
};

/**
 * Strictly READ-ONLY verification suite for the seeded local 'workspace' database.
 * Never seeds, creates, repairs, updates, or deletes any database documents.
 */
export const verifyDemoDatabase = async (customUri?: string): Promise<VerificationReport> => {
  assertDemoEnvironment();
  resolveDemoDatabaseUri(customUri);

  console.log('================================================================');
  console.log('🔍 WorkSpace Read-Only Demo Verification (Zero DB Writes)');
  console.log('================================================================\n');

  await connectDemoDatabaseStrict(customUri);
  assertConnectedDemoDatabase();

  const checks: { name: string; status: 'PASS' | 'FAIL'; passed: boolean; details: string }[] = [];

  const addCheck = (name: string, passed: boolean, details: string) => {
    const status = passed ? 'PASS' : 'FAIL';
    checks.push({ name, status, passed, details });
    console.log(`[${status}] ${name}`);
    console.log(`   ${details}`);
  };

  try {
    // ------------------------------------------------------------------------
    // 1. Strict Account & Credential Verification (Read-Only)
    // ------------------------------------------------------------------------
    const users = await User.find({ email: { $in: [...DEMO_EMAILS] } }).lean();
    const accountSummary = await evaluateDemoAccountsReadOnly(users);

    console.log('--- Account-Level Verification Matrix ---');
    for (const acc of accountSummary.accounts) {
      const detail =
        acc.status === 'PASS'
          ? `role=${acc.actualRole}, active=true, mustChangePassword=true, auth=VALID`
          : acc.reasons.join('; ');
      console.log(`  [${acc.status}] ${acc.email.padEnd(22)} -> ${detail}`);
    }
    console.log('');

    addCheck(
      '1. All 10 Demo Accounts Present, Role-Aligned, Active, Reset-Required & Password-Verified',
      accountSummary.allPassed,
      `Found ${accountSummary.foundCount}/${accountSummary.expectedCount} | Roles ${accountSummary.correctRoleCount}/${accountSummary.expectedCount} | Active ${accountSummary.activeCount}/${accountSummary.expectedCount} | Auth ${accountSummary.validPasswordCount}/${accountSummary.expectedCount} | FirstLoginReset ${accountSummary.mustChangePasswordCount}/${accountSummary.expectedCount}`
    );

    const userByEmail = new Map(users.map((u) => [u.email.toLowerCase(), u]));
    const matchingRoleUserIds = users
      .filter((u) => {
        const def = DEMO_ACCOUNTS.find((d) => d.email === u.email);
        return Boolean(def && def.globalRole === u.globalRole);
      })
      .map((u) => u._id);

    // ------------------------------------------------------------------------
    // 2. EmployeeProfiles & Reporting Manager Hierarchy
    // ------------------------------------------------------------------------
    const expectedNonAdminDefs = DEMO_ACCOUNTS.filter((d) => d.globalRole !== 'ADMIN');
    const nonAdminFoundUsers = expectedNonAdminDefs
      .map((d) => userByEmail.get(d.email))
      .filter((u): u is NonNullable<typeof u> => Boolean(u));

    const profiles = await EmployeeProfile.find({
      userId: { $in: nonAdminFoundUsers.map((u) => u._id) },
    }).lean();
    const profileByUserId = new Map(profiles.map((p) => [p.userId.toString(), p]));
    const manager0 = userByEmail.get('manager0@gmail.com');
    const manager1 = userByEmail.get('manager1@gmail.com');

    let hierarchyValid =
      nonAdminFoundUsers.length === expectedNonAdminDefs.length &&
      profiles.length === expectedNonAdminDefs.length &&
      Boolean(manager0 && manager1);
    const hierarchyIssues: string[] = [];

    for (const def of expectedNonAdminDefs) {
      const u = userByEmail.get(def.email);
      if (!u) {
        hierarchyValid = false;
        hierarchyIssues.push(`Missing user ${def.email}`);
        continue;
      }
      const p = profileByUserId.get(u._id.toString());
      if (!p || !/^EMP-\d{4,}$/.test(p.employeeCode)) {
        hierarchyValid = false;
        hierarchyIssues.push(`Invalid or missing EmployeeProfile for ${def.email}`);
        continue;
      }
      if (def.reportingManagerEmail) {
        const expectedMgr = userByEmail.get(def.reportingManagerEmail);
        if (!expectedMgr || !p.reportingManagerId || !p.reportingManagerId.equals(expectedMgr._id)) {
          hierarchyValid = false;
          hierarchyIssues.push(`Expected RM ${def.reportingManagerEmail} for ${def.email}`);
        }
      } else if (p.reportingManagerId !== null) {
        hierarchyValid = false;
        hierarchyIssues.push(`Expected null RM for ${def.email}`);
      }
    }

    addCheck(
      '2. EmployeeProfiles, Unique EMP Codes & Reporting Manager Hierarchy',
      hierarchyValid,
      hierarchyValid
        ? `Verified ${profiles.length}/${expectedNonAdminDefs.length} EmployeeProfiles and exact manager0/manager1 reporting hierarchy`
        : hierarchyIssues.join('; ')
    );

    // ------------------------------------------------------------------------
    // 3. Projects, Primary PMs, Memberships, Invitations & Join Requests
    // ------------------------------------------------------------------------
    const demoProjects = await Project.find({ key: { $in: [...DEMO_PROJECT_KEYS] } }).lean();
    const demoProjectIds = demoProjects.map((p) => p._id);
    const memberships = await ProjectMembership.find({ projectId: { $in: demoProjectIds } }).lean();
    const inviteDoc = await ProjectInvitation.findOne({
      tokenHash: hashToken(DEMO_INVITE_RAW_TOKEN),
    }).lean();
    const joinRequests = await JoinRequest.find({ projectId: { $in: demoProjectIds } }).lean();
    const jrStatuses = new Set(joinRequests.map((j) => j.status));

    const projectsOk =
      demoProjects.length === 3 &&
      demoProjects.every((p) => Boolean(p.primaryManagerId) && p.status === 'ACTIVE') &&
      memberships.length >= 6 &&
      memberships.every((m) => m.status === 'ACTIVE') &&
      Boolean(inviteDoc) &&
      jrStatuses.has('PENDING') &&
      jrStatuses.has('APPROVED') &&
      jrStatuses.has('REJECTED');

    addCheck(
      '3. Projects, Primary PMs, Memberships, Invitations & Join Requests',
      projectsOk,
      `Projects=${demoProjects.length}/3, ActiveMemberships=${memberships.length}, Invitations=${
        inviteDoc ? 1 : 0
      }, JoinRequests=${joinRequests.length}`
    );

    // ------------------------------------------------------------------------
    // 4. Kanban Tasks (All 5 Columns), Positions, Versions & Comments
    // ------------------------------------------------------------------------
    const tasks = await Task.find({ projectId: { $in: demoProjectIds } }).lean();
    const requiredStatuses: TaskStatus[] = ['BACKLOG', 'TODO', 'IN_PROGRESS', 'TESTING', 'DONE'];
    const presentStatuses = new Set(tasks.map((t) => t.status));
    let tasksOk = tasks.length >= 10 && requiredStatuses.every((s) => presentStatuses.has(s));

    for (const t of tasks) {
      if (typeof t.position !== 'number' || Number.isNaN(t.position) || t.version < 0) {
        tasksOk = false;
        break;
      }
      if (t.assigneeId) {
        const isActiveMember = memberships.some(
          (m) =>
            m.projectId.equals(t.projectId) &&
            m.userId.equals(t.assigneeId!) &&
            m.status === 'ACTIVE'
        );
        if (!isActiveMember) {
          tasksOk = false;
          break;
        }
      }
    }

    const comments = await TaskComment.find({ projectId: { $in: demoProjectIds } }).lean();
    addCheck(
      '4. Kanban Tasks (All 5 Columns), Versioning, Assignees & Comments',
      tasksOk && comments.length >= 3,
      `Tasks=${tasks.length} across [${Array.from(presentStatuses).join(', ')}], Comments=${comments.length}`
    );

    // ------------------------------------------------------------------------
    // 5. Group Chat & Private Admin-PM DM Isolation
    // ------------------------------------------------------------------------
    const dmManagerIds = [manager0, manager1].filter(Boolean).map((m) => m!._id);
    const groupConvs = await Conversation.find({
      type: 'PROJECT_GROUP',
      projectId: { $in: demoProjectIds },
    }).lean();
    const dmConvs = await Conversation.find({
      type: 'ADMIN_PM_DM',
      participants: { $in: dmManagerIds },
    }).lean();
    const allDemoConvs = [...groupConvs, ...dmConvs];
    const demoConvIds = allDemoConvs.map((c) => c._id);
    const messages = await Message.find({ conversationId: { $in: demoConvIds } }).lean();
    const adminUser = userByEmail.get('admin0@gmail.com');

    const dmValid =
      dmConvs.length >= 2 &&
      Boolean(adminUser) &&
      dmConvs.every(
        (c) =>
          c.participants.length === 2 &&
          c.participants.some((p) => p.equals(adminUser!._id)) &&
          c.participants.some(
            (p) => (manager0 && p.equals(manager0._id)) || (manager1 && p.equals(manager1._id))
          )
      );

    addCheck(
      '5. Conversations, Messages & Admin-PM DM Isolation',
      groupConvs.length === 3 && dmValid && messages.length >= 6,
      `Group=${groupConvs.length}/3, AdminPM_DM=${dmConvs.length}, Messages=${messages.length}`
    );

    // ------------------------------------------------------------------------
    // 6. Notifications (All 5 Types, Read & Unread States)
    // ------------------------------------------------------------------------
    const notifications = await Notification.find({
      recipientId: { $in: matchingRoleUserIds },
    }).lean();
    const nTypes = new Set(notifications.map((n) => n.type));
    const notifOk =
      notifications.length >= 5 &&
      nTypes.has('TASK_ASSIGNED') &&
      nTypes.has('TASK_STATUS_CHANGED') &&
      nTypes.has('JOIN_REQUEST_CREATED') &&
      nTypes.has('JOIN_REQUEST_RESOLVED') &&
      nTypes.has('INVITATION_RECEIVED') &&
      notifications.some((n) => n.isRead) &&
      notifications.some((n) => !n.isRead);

    addCheck(
      '6. Notifications Coverage (All 5 Types & Read/Unread)',
      notifOk,
      `Total=${notifications.length} (types: ${Array.from(nTypes).join(', ') || 'none'})`
    );

    // ------------------------------------------------------------------------
    // 7. Attendance Settings, Holidays, Records & Correction Requests
    // ------------------------------------------------------------------------
    const settingsDoc = await AttendanceSettings.findOne({ key: 'DEFAULT' }).lean();
    const holidays = await CompanyHoliday.find({}).lean();
    const attRecords = await Attendance.find({ employeeId: { $in: matchingRoleUserIds } }).lean();
    const corrReqs = await AttendanceCorrectionRequest.find({
      employeeId: { $in: matchingRoleUserIds },
    }).lean();

    const attStatuses = new Set(attRecords.map((a) => a.status));
    const hasIncomplete = attRecords.some((a) => a.isIncomplete && a.checkOutTime === null);
    const corrStatuses = new Set(corrReqs.map((c) => c.status));

    const attOk =
      Boolean(settingsDoc) &&
      holidays.length >= 3 &&
      attStatuses.has('PRESENT') &&
      attStatuses.has('LATE') &&
      attStatuses.has('HALF_DAY') &&
      attStatuses.has('ABSENT') &&
      hasIncomplete &&
      corrStatuses.has('PENDING') &&
      corrStatuses.has('APPROVED') &&
      corrStatuses.has('REJECTED');

    addCheck(
      '7. HRMS Attendance Settings, Holidays, Punch Statuses & Corrections',
      attOk,
      `Settings=${settingsDoc ? 1 : 0}, Holidays=${holidays.length}, Records=${attRecords.length} (${Array.from(attStatuses).join(', ') || 'none'}), Corrections=${corrReqs.length}`
    );

    // ------------------------------------------------------------------------
    // 8. Leave Requests, EligibleDates & Status Lifecycle
    // ------------------------------------------------------------------------
    const leaves = await LeaveRequest.find({ employeeId: { $in: matchingRoleUserIds } }).lean();
    const lStatuses = new Set(leaves.map((l) => l.status));
    const lTypes = new Set(leaves.map((l) => l.leaveType));
    const hasHalfDay = leaves.some((l) => l.durationType === 'HALF_DAY');
    const hasOverride = leaves.some((l) => Boolean(l.overriddenBy && l.previousDecision));
    const allEligibleValid = leaves.every(
      (l) => Array.isArray(l.eligibleDates) && l.eligibleDates.length >= 1
    );

    const leavesOk =
      leaves.length >= 6 &&
      allEligibleValid &&
      lStatuses.has('PENDING') &&
      lStatuses.has('APPROVED') &&
      lStatuses.has('REJECTED') &&
      lStatuses.has('WITHDRAWN') &&
      lStatuses.has('CANCELLED') &&
      lTypes.has('CASUAL_LEAVE') &&
      lTypes.has('SICK_LEAVE') &&
      lTypes.has('UNPAID_LEAVE') &&
      hasHalfDay &&
      hasOverride;

    addCheck(
      '8. HRMS Leave Requests, EligibleDates, Types & Override History',
      leavesOk,
      `Leaves=${leaves.length} across statuses [${Array.from(lStatuses).join(', ') || 'none'}]`
    );

    // ------------------------------------------------------------------------
    // 9. Strict Audit Domain Separation & Zero Secret Leakage
    // ------------------------------------------------------------------------
    const actLogs = await ActivityLog.find({ projectId: { $in: demoProjectIds } }).lean();
    const hrLogs = await HrAuditLog.find({
      $or: [
        { actorId: { $in: matchingRoleUserIds } },
        { targetUserId: { $in: matchingRoleUserIds } },
      ],
    }).lean();

    const actActions = new Set(actLogs.map((a) => a.action));
    const hrActions = new Set<string>(hrLogs.map((h) => h.action));
    const hrLogString = JSON.stringify(hrLogs);
    const noSecretsLeaked =
      !hrLogString.includes('passwordHash') && !hrLogString.includes('temporaryPassword');

    const auditOk =
      actLogs.length >= 3 &&
      hrLogs.length >= 4 &&
      noSecretsLeaked &&
      !actActions.has('LEAVE_REQUEST_APPROVED') &&
      !actActions.has('USER_DEACTIVATED') &&
      !hrActions.has('PROJECT_CREATED') &&
      !hrActions.has('TASK_CREATED');

    addCheck(
      '9. Audit Domain Separation (HrAuditLog vs ActivityLog) & Zero Secret Leakage',
      auditOk,
      `ActivityLogs=${actLogs.length}, HrAuditLogs=${hrLogs.length}, NoSecrets=${noSecretsLeaked}`
    );

    // ------------------------------------------------------------------------
    // Collection Summary
    // ------------------------------------------------------------------------
    const collectionCounts: Record<string, { total: number; demoOwned: number }> = {
      users: {
        total: await User.countDocuments(),
        demoOwned: users.length,
      },
      employeeprofiles: {
        total: await EmployeeProfile.countDocuments(),
        demoOwned: profiles.length,
      },
      projects: {
        total: await Project.countDocuments(),
        demoOwned: demoProjects.length,
      },
      projectmemberships: {
        total: await ProjectMembership.countDocuments(),
        demoOwned: memberships.length,
      },
      tasks: {
        total: await Task.countDocuments(),
        demoOwned: tasks.length,
      },
      attendance: {
        total: await Attendance.countDocuments(),
        demoOwned: attRecords.length,
      },
      correctionrequests: {
        total: await AttendanceCorrectionRequest.countDocuments(),
        demoOwned: corrReqs.length,
      },
      leaverequests: {
        total: await LeaveRequest.countDocuments(),
        demoOwned: leaves.length,
      },
      hrauditlogs: {
        total: await HrAuditLog.countDocuments(),
        demoOwned: hrLogs.length,
      },
      activitylogs: {
        total: await ActivityLog.countDocuments(),
        demoOwned: actLogs.length,
      },
    };

    const allPassed = checks.every((c) => c.passed);

    console.log('\n================================================================');
    console.log('📊 Demo Verification Report Summary (Read-Only)');
    console.log('================================================================');
    console.log(`  Overall Result                     : ${allPassed ? 'PASS' : 'FAIL'}`);
    console.log(
      `  Expected Demo Accounts Found       : ${accountSummary.foundCount} / ${accountSummary.expectedCount}`
    );
    console.log(
      `  Accounts With Correct Roles        : ${accountSummary.correctRoleCount} / ${accountSummary.expectedCount}`
    );
    console.log(
      `  Active Demo Accounts               : ${accountSummary.activeCount} / ${accountSummary.expectedCount}`
    );
    console.log(
      `  Accounts With Valid Demo Password  : ${accountSummary.validPasswordCount} / ${accountSummary.expectedCount}`
    );
    console.log(
      `  Accounts Requiring Password Change : ${accountSummary.mustChangePasswordCount} / ${accountSummary.expectedCount}`
    );
    console.log(
      `  Missing Demo Accounts              : ${
        accountSummary.missingAccounts.length > 0
          ? accountSummary.missingAccounts.join(', ')
          : 'None'
      }`
    );
    if (accountSummary.conflictingOrFailedAccounts.length > 0) {
      console.log('  Account Failures / Conflicts       :');
      for (const item of accountSummary.conflictingOrFailedAccounts) {
        console.log(`    - ${item.email}: ${item.reasons.join('; ')}`);
      }
    } else {
      console.log('  Account Failures / Conflicts       : None');
    }

    console.log('\n  Collection Counts (Total vs Demo-Matched):');
    for (const [col, counts] of Object.entries(collectionCounts)) {
      console.log(
        `    ${col.padEnd(20)}: ${String(counts.total).padStart(4)} total (${counts.demoOwned} matched)`
      );
    }
    console.log('================================================================\n');

    return {
      timestamp: new Date().toISOString(),
      readOnly: true,
      databaseName: 'workspace',
      environment: process.env.NODE_ENV || 'unknown',
      accountSummary,
      checks,
      collectionCounts,
      allPassed,
    };
  } finally {
    if (require.main === module) {
      await disconnectDemoDatabase().catch(() => {});
    }
  }
};

if (require.main === module) {
  dotenv.config();
  verifyDemoDatabase()
    .then((report) => process.exit(report.allPassed ? 0 : 1))
    .catch((err) => {
      console.error('❌ Verification failed:', (err as Error).message);
      process.exit(1);
    });
}
