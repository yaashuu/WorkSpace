process.env.NODE_ENV = 'test';

import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { app } from '../app';
import {
  connectTestDatabase,
  disconnectDatabase,
  assertTestDatabaseConnection,
} from '../config/database';
import { User } from '../models/User';
import { EmployeeProfile } from '../models/EmployeeProfile';
import { Project } from '../models/Project';
import { ProjectMembership } from '../models/ProjectMembership';
import { Conversation } from '../models/Conversation';
import { ActivityLog } from '../models/ActivityLog';
import { HrAuditLog } from '../models/HrAuditLog';
import { Attendance } from '../models/Attendance';
import { AttendanceSettings } from '../models/AttendanceSettings';
import { CompanyHoliday } from '../models/CompanyHoliday';
import { LeaveRequest } from '../models/LeaveRequest';
import { hashPassword } from '../utils/password';
import { signToken } from '../utils/jwt';
import {
  getLocalDateString,
  getLocalDayOfWeek,
  localDateTimeToUtcDate,
} from '../utils/attendanceTime';
import { runAutoAbsentMarking } from '../services/attendanceService';

const TEST_PORT = 5084;
const BASE_URL = `http://localhost:${TEST_PORT}/api/v1`;
const TEST_DOMAIN = 'hrms-p4-test.com';

let passed = 0;
let failed = 0;

async function testCase(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ✔ [PASS] ${name}`);
  } catch (err: unknown) {
    failed++;
    console.error(`  ✘ [FAIL] ${name}`);
    console.error(`     ${(err as Error).message}`);
  }
}

const addDays = (dateStr: string, offset: number): string => {
  const [y, m, d] = dateStr.split('-').map((v) => Number.parseInt(v, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + offset));
  return `${String(dt.getUTCFullYear()).padStart(4, '0')}-${String(
    dt.getUTCMonth() + 1
  ).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
};

const findNextWeekday = (startFrom: string, targetDow: number): string => {
  let cursor = startFrom;
  for (let i = 0; i < 14; i++) {
    if (getLocalDayOfWeek(cursor) === targetDow) return cursor;
    cursor = addDays(cursor, 1);
  }
  return startFrom;
};

async function cleanup() {
  assertTestDatabaseConnection();
  const users = await User.find({ email: new RegExp(`@${TEST_DOMAIN}$`, 'i') }).select('_id');
  const userIds = users.map((u) => u._id);
  const projects = await Project.find({ key: /^P4HR/ }).select('_id');
  const projectIds = projects.map((p) => p._id);

  await LeaveRequest.deleteMany({ employeeId: { $in: userIds } });
  await Attendance.deleteMany({ employeeId: { $in: userIds } });
  await CompanyHoliday.deleteMany({ name: /^P4 Test/ });
  await AttendanceSettings.deleteMany({});

  if (userIds.length > 0 || projectIds.length > 0) {
    await ProjectMembership.deleteMany({
      $or: [{ userId: { $in: userIds } }, { projectId: { $in: projectIds } }],
    });
    await Conversation.deleteMany({ projectId: { $in: projectIds } });
    await ActivityLog.deleteMany({ projectId: { $in: projectIds } });
    await Project.deleteMany({ _id: { $in: projectIds } });
    await EmployeeProfile.deleteMany({ userId: { $in: userIds } });
    await HrAuditLog.deleteMany({
      $or: [{ actorId: { $in: userIds } }, { targetUserId: { $in: userIds } }],
    });
    await User.deleteMany({ _id: { $in: userIds } });
  }
}

async function runTests() {
  console.log('================================================================');
  console.log('WorkSpace Phase 4 — Leave Management Verification');
  console.log('================================================================\n');

  await connectTestDatabase();
  assertTestDatabaseConnection();
  await cleanup();

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(TEST_PORT, () => resolve()));
  console.log(`Test HTTP server listening on ${BASE_URL}\n`);

  try {
    const pwdHash = await hashPassword('Phase4Pass123!');

    const adminUser = await User.create({
      email: `admin@${TEST_DOMAIN}`,
      fullName: 'Phase4 Admin',
      passwordHash: pwdHash,
      globalRole: 'ADMIN',
      isActive: true,
      mustChangePassword: false,
    });
    const adminToken = signToken({
      userId: adminUser._id.toString(),
      email: adminUser.email,
      globalRole: 'ADMIN',
    });

    const createTestUser = async (payload: {
      fullName: string;
      email: string;
      globalRole: 'HR_MANAGER' | 'MANAGER' | 'EMPLOYEE';
      reportingManagerId?: string | null;
    }) => {
      const res = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fullName: payload.fullName,
          email: payload.email,
          globalRole: payload.globalRole,
          reportingManagerId: payload.reportingManagerId ?? null,
          temporaryPassword: 'TempPass123!',
        }),
      });
      assert.equal(res.status, 201, `Failed creating ${payload.email}`);
      const body = await res.json();
      const userId = body.data.user._id as string;
      await User.updateOne({ _id: userId }, { $set: { mustChangePassword: false } });
      return {
        userId,
        employeeCode: body.data.employeeProfile.employeeCode as string,
        token: signToken({
          userId,
          email: payload.email,
          globalRole: payload.globalRole,
        }),
      };
    };

    const hr1 = await createTestUser({
      fullName: 'Phase4 HR Primary',
      email: `hr1@${TEST_DOMAIN}`,
      globalRole: 'HR_MANAGER',
    });
    const hr2 = await createTestUser({
      fullName: 'Phase4 HR Peer',
      email: `hr2@${TEST_DOMAIN}`,
      globalRole: 'HR_MANAGER',
    });
    const seniorMgr = await createTestUser({
      fullName: 'Phase4 Senior Manager',
      email: `senior-mgr@${TEST_DOMAIN}`,
      globalRole: 'MANAGER',
    });
    const mgr1 = await createTestUser({
      fullName: 'Phase4 Reporting Manager 1',
      email: `mgr1@${TEST_DOMAIN}`,
      globalRole: 'MANAGER',
      reportingManagerId: seniorMgr.userId,
    });
    const mgr2NoParent = await createTestUser({
      fullName: 'Phase4 Manager No Parent',
      email: `mgr2@${TEST_DOMAIN}`,
      globalRole: 'MANAGER',
      reportingManagerId: null,
    });
    const empWithRm = await createTestUser({
      fullName: 'Phase4 Employee Under Mgr1',
      email: `emp-rm@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: mgr1.userId,
    });
    const empNoRm = await createTestUser({
      fullName: 'Phase4 Employee No RM',
      email: `emp-norm@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: null,
    });
    const empOtherRm = await createTestUser({
      fullName: 'Phase4 Employee Under Mgr2',
      email: `emp-other@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: mgr2NoParent.userId,
    });
    const empProjectOnly = await createTestUser({
      fullName: 'Phase4 Project Member Only',
      email: `emp-proj@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: null,
    });
    const empApprovedToday = await createTestUser({
      fullName: 'Phase4 Approved Today',
      email: `emp-att-app@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: mgr1.userId,
    });
    const empPendingToday = await createTestUser({
      fullName: 'Phase4 Pending Today',
      email: `emp-att-pen@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: mgr1.userId,
    });
    const empRejectedToday = await createTestUser({
      fullName: 'Phase4 Rejected Today',
      email: `emp-att-rej@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: mgr1.userId,
    });
    const empCancelledToday = await createTestUser({
      fullName: 'Phase4 Cancelled Today',
      email: `emp-att-can@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: mgr1.userId,
    });
    const empWithdrawnToday = await createTestUser({
      fullName: 'Phase4 Withdrawn Today',
      email: `emp-att-wit@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: mgr1.userId,
    });

    // Create project managed by mgr1 with empProjectOnly as project member (NOT reporting manager)
    const projRes = await fetch(`${BASE_URL}/projects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Phase4 Scoped Project',
        key: 'P4HRPROJ',
        primaryManagerId: mgr1.userId,
      }),
    });
    assert.equal(projRes.status, 201);
    const projId = (await projRes.json()).data.project._id as string;
    await ProjectMembership.create({
      projectId: projId,
      userId: empProjectOnly.userId,
      role: 'MEMBER',
      status: 'ACTIVE',
    });

    // Configure Monday-Friday working days in Asia/Kolkata and add a Monday holiday next week
    const todayStr = getLocalDateString(new Date(), 'Asia/Kolkata');
    const nextFriday = findNextWeekday(addDays(todayStr, 2), 5); // upcoming Friday >= today + 2
    const nextMonday = addDays(nextFriday, 3);
    const nextTuesday = addDays(nextFriday, 4);
    const nextWednesday = addDays(nextFriday, 5);
    const nextSaturday = addDays(nextFriday, 1);
    const nextSunday = addDays(nextFriday, 2);

    await fetch(`${BASE_URL}/attendance/settings`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        officeStartTime: '09:30',
        officeEndTime: '18:30',
        workingDays: [1, 2, 3, 4, 5],
        timezone: 'Asia/Kolkata',
      }),
    });

    const holRes = await fetch(`${BASE_URL}/attendance/holidays`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: nextMonday,
        name: 'P4 Test Founder Holiday',
        description: 'Holiday Monday exclusion check',
      }),
    });
    assert.equal(holRes.status, 201);

    // ------------------------------------------------------------------------
    // Suite 1: Request Creation, Validation, Fixed Types, Holidays & Snapshots
    // ------------------------------------------------------------------------
    console.log('--- Suite 1: Leave Creation, Validation, Working Days & Snapshots ---');

    await testCase('All 3 leave types accepted; duration excludes weekends & holidays and stays historically immutable', async () => {
      // Friday through Tuesday (Sat/Sun weekly off + Monday CompanyHoliday) => strictly Friday & Tuesday = 2 days!
      const res = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empWithRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: nextFriday,
          endDate: nextTuesday,
          durationType: 'FULL_DAY',
          reason: 'Family function out of station',
        }),
      });
      assert.equal(res.status, 201);
      const created = (await res.json()).data.leaveRequest;
      assert.equal(created.totalLeaveDays, 2);
      assert.deepEqual(created.eligibleDates, [nextFriday, nextTuesday]);
      assert.equal(created.status, 'PENDING');
      assert.equal(created.assignedApproverId, mgr1.userId);
      assert.equal(created.assignedApproverRole, 'MANAGER');

      // Half-day on Wednesday => 0.5 day
      const halfRes = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empOtherRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'SICK_LEAVE',
          startDate: nextWednesday,
          endDate: nextWednesday,
          durationType: 'HALF_DAY',
          reason: 'Morning medical appointment',
        }),
      });
      assert.equal(halfRes.status, 201);
      const halfReq = (await halfRes.json()).data.leaveRequest;
      assert.equal(halfReq.totalLeaveDays, 0.5);
      assert.deepEqual(halfReq.eligibleDates, [nextWednesday]);

      // UNPAID_LEAVE works for MANAGER and routes to seniorMgr
      const mgrLeaveRes = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'UNPAID_LEAVE',
          startDate: addDays(nextWednesday, 7),
          endDate: addDays(nextWednesday, 7),
          durationType: 'FULL_DAY',
          reason: 'Personal unpaid day off',
        }),
      });
      assert.equal(mgrLeaveRes.status, 201);
      const mgrLeave = (await mgrLeaveRes.json()).data.leaveRequest;
      assert.equal(mgrLeave.assignedApproverId, seniorMgr.userId);
      assert.equal(mgrLeave.assignedApproverRole, 'MANAGER');

      // Changing future working days afterward must NOT mutate previously recorded totalLeaveDays
      await fetch(`${BASE_URL}/attendance/settings`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          officeStartTime: '09:30',
          officeEndTime: '18:30',
          workingDays: [1, 2, 3, 4, 5, 6],
          timezone: 'Asia/Kolkata',
        }),
      });
      const persisted = await LeaveRequest.findById(created._id).lean();
      assert.equal(persisted?.totalLeaveDays, 2);
      assert.deepEqual(persisted?.eligibleDates, [nextFriday, nextTuesday]);

      // Restore Mon-Fri working days cleanly
      await fetch(`${BASE_URL}/attendance/settings`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          officeStartTime: '09:30',
          officeEndTime: '18:30',
          workingDays: [1, 2, 3, 4, 5],
          timezone: 'Asia/Kolkata',
        }),
      });
    });

    await testCase('ADMIN blocked; invalid types, dates, half-days, holiday-only spans, and spoofed fields rejected', async () => {
      // ADMIN excluded (403)
      const adminApply = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: nextWednesday,
          endDate: nextWednesday,
          durationType: 'FULL_DAY',
          reason: 'Admin should not be able to submit leave',
        }),
      });
      assert.equal(adminApply.status, 403);
      assert.equal((await adminApply.json()).error?.code, 'ADMIN_LEAVE_NOT_SUPPORTED');

      // Invalid leaveType (400)
      const badType = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empWithRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'ANNUAL_LEAVE',
          startDate: nextWednesday,
          endDate: nextWednesday,
          durationType: 'FULL_DAY',
          reason: 'Unsupported dynamic leave type',
        }),
      });
      assert.equal(badType.status, 400);

      // Invalid calendar date (400)
      const badDate = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empWithRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: '2027-02-30',
          endDate: '2027-02-30',
          durationType: 'FULL_DAY',
          reason: 'Invalid calendar date test',
        }),
      });
      assert.equal(badDate.status, 400);

      // Past / backdated leave rejected (400)
      const pastDate = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empWithRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: '2024-01-10',
          endDate: '2024-01-10',
          durationType: 'FULL_DAY',
          reason: 'Backdated request must fail',
        }),
      });
      assert.equal(pastDate.status, 400);
      assert.equal((await pastDate.json()).error?.code, 'PAST_DATE_NOT_ALLOWED');

      // Start > end rejected (400)
      const inverted = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empWithRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: nextWednesday,
          endDate: nextTuesday,
          durationType: 'FULL_DAY',
          reason: 'Inverted range test',
        }),
      });
      assert.equal(inverted.status, 400);

      // Half-day across multiple dates rejected (400)
      const multiHalf = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empWithRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: nextTuesday,
          endDate: nextWednesday,
          durationType: 'HALF_DAY',
          reason: 'Multi-day half day must fail',
        }),
      });
      assert.equal(multiHalf.status, 400);

      // Leave spanning ONLY weekend & company holiday (Sat..Mon) rejected (400 NO_ELIGIBLE_WORKING_DAYS)
      const zeroDays = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empNoRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: nextSaturday,
          endDate: nextMonday,
          durationType: 'FULL_DAY',
          reason: 'Only off days and holiday',
        }),
      });
      assert.equal(zeroDays.status, 400);
      assert.equal((await zeroDays.json()).error?.code, 'NO_ELIGIBLE_WORKING_DAYS');

      // Spoofing employeeId / status / assignedApproverId / totalLeaveDays rejected (.strict() -> 400)
      const spoofRes = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empNoRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: nextWednesday,
          endDate: nextWednesday,
          durationType: 'FULL_DAY',
          reason: 'Spoof attempt with extra keys',
          employeeId: empWithRm.userId,
          status: 'APPROVED',
          assignedApproverId: mgr1.userId,
          totalLeaveDays: 99,
        }),
      });
      assert.equal(spoofRes.status, 400);
    });

    // ------------------------------------------------------------------------
    // Suite 2: Approval Hierarchy, Project vs Reporting Isolation, Overrides
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 2: Approval Hierarchy, PM Isolation & Explicit Overrides ---');

    await testCase('Reporting Manager approves/rejects direct reports; cross-manager & project-only approvals blocked', async () => {
      // Find empWithRm's pending leave on nextFriday..nextTuesday
      const empMyRes = await fetch(`${BASE_URL}/leave/me`, {
        headers: { Authorization: `Bearer ${empWithRm.token}` },
      });
      const empReqId = (await empMyRes.json()).data.leaveRequests[0]._id as string;

      // Project member only applies (no Reporting Manager -> routes to HR_MANAGER)
      const projMemberApply = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empProjectOnly.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: nextWednesday,
          endDate: nextWednesday,
          durationType: 'FULL_DAY',
          reason: 'Project member leave without RM',
        }),
      });
      assert.equal(projMemberApply.status, 201);
      const projMemberReq = (await projMemberApply.json()).data.leaveRequest;
      assert.equal(projMemberReq.assignedApproverRole, 'HR_MANAGER');

      // mgr1 is Primary PM of P4HRPROJ, NOT empProjectOnly's Reporting Manager -> MUST get 403!
      const pmBypass = await fetch(`${BASE_URL}/leave/${projMemberReq._id}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(pmBypass.status, 403);

      // mgr1 CANNOT approve empOtherRm's request (direct report of mgr2NoParent)
      const empOtherList = await fetch(`${BASE_URL}/leave/me`, {
        headers: { Authorization: `Bearer ${empOtherRm.token}` },
      });
      const empOtherReqId = (await empOtherList.json()).data.leaveRequests[0]._id as string;
      const crossMgr = await fetch(`${BASE_URL}/leave/${empOtherReqId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(crossMgr.status, 403);

      // mgr1 cannot approve own request
      const mgr1OwnList = await fetch(`${BASE_URL}/leave/me`, {
        headers: { Authorization: `Bearer ${mgr1.token}` },
      });
      const mgr1OwnReqId = (await mgr1OwnList.json()).data.leaveRequests[0]._id as string;
      const mgrSelfApprove = await fetch(`${BASE_URL}/leave/${mgr1OwnReqId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(mgrSelfApprove.status, 403);

      // seniorMgr (mgr1's assigned Reporting Manager) CAN approve mgr1's leave request
      const seniorApproveMgr = await fetch(`${BASE_URL}/leave/${mgr1OwnReqId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${seniorMgr.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(seniorApproveMgr.status, 200);
      assert.equal((await seniorApproveMgr.json()).data.leaveRequest.status, 'APPROVED');

      // HR cannot approve/reject empWithRm's request while assigned to active Reporting Manager mgr1
      const hrBypassRm = await fetch(`${BASE_URL}/leave/${empReqId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(hrBypassRm.status, 403);

      // mgr1 approves direct report empWithRm's leave cleanly (200)
      const rmApprove = await fetch(`${BASE_URL}/leave/${empReqId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(rmApprove.status, 200);
      assert.equal((await rmApprove.json()).data.leaveRequest.status, 'APPROVED');

      // mgr2NoParent rejects empOtherRm cleanly with reason (missing reason fails 400 first)
      const rejNoReason = await fetch(`${BASE_URL}/leave/${empOtherReqId}/reject`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr2NoParent.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(rejNoReason.status, 400);

      const rmReject = await fetch(`${BASE_URL}/leave/${empOtherReqId}/reject`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr2NoParent.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ rejectionReason: 'Sprint release deadline week' }),
      });
      assert.equal(rmReject.status, 200);
      assert.equal((await rmReject.json()).data.leaveRequest.status, 'REJECTED');

      // Ordinary approve endpoint cannot re-approve already REJECTED request (409)
      const ordinaryReapprove = await fetch(`${BASE_URL}/leave/${empOtherReqId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(ordinaryReapprove.status, 409);

      // HR_MANAGER overrides RM's REJECTED decision -> APPROVED (missing reason rejected 400 first)
      const overrideNoReason = await fetch(`${BASE_URL}/leave/${empOtherReqId}/override`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'APPROVED' }),
      });
      assert.equal(overrideNoReason.status, 400);

      const hrOverride = await fetch(`${BASE_URL}/leave/${empOtherReqId}/override`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision: 'APPROVED',
          overrideReason: 'Medical certificate verified by HR',
        }),
      });
      assert.equal(hrOverride.status, 200);
      const overridden = (await hrOverride.json()).data.leaveRequest;
      assert.equal(overridden.status, 'APPROVED');
      assert.equal(overridden.previousDecision.status, 'REJECTED');
      assert.equal(overridden.previousDecision.decidedByRole, 'MANAGER');
      assert.equal(overridden.overrideReason, 'Medical certificate verified by HR');

      // ADMIN can override HR's decision back to REJECTED
      const adminOverride = await fetch(`${BASE_URL}/leave/${empOtherReqId}/override`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision: 'REJECTED',
          overrideReason: 'Executive staffing freeze review',
        }),
      });
      assert.equal(adminOverride.status, 200);
      assert.equal((await adminOverride.json()).data.leaveRequest.status, 'REJECTED');

      // HR_MANAGER cannot override a decision made by ADMIN (403)
      const hrOverrideAdmin = await fetch(`${BASE_URL}/leave/${empOtherReqId}/override`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision: 'APPROVED',
          overrideReason: 'HR attempting to override Admin decision',
        }),
      });
      assert.equal(hrOverrideAdmin.status, 403);
    });

    await testCase('Fallback routing to HR_MANAGER for Employees/Managers without RM, and exclusive ADMIN review for HR_MANAGER requests', async () => {
      // Employee without RM routes to HR_MANAGER
      const noRmApply = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empNoRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: nextTuesday,
          endDate: nextTuesday,
          durationType: 'FULL_DAY',
          reason: 'Employee with no RM check',
        }),
      });
      assert.equal(noRmApply.status, 201);
      const noRmReq = (await noRmApply.json()).data.leaveRequest;
      assert.equal(noRmReq.assignedApproverRole, 'HR_MANAGER');

      const hrApproveNoRm = await fetch(`${BASE_URL}/leave/${noRmReq._id}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(hrApproveNoRm.status, 200);

      // Manager without RM routes to HR_MANAGER
      const mgrNoParentApply = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr2NoParent.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: nextWednesday,
          endDate: nextWednesday,
          durationType: 'FULL_DAY',
          reason: 'Manager with no RM check',
        }),
      });
      assert.equal(mgrNoParentApply.status, 201);
      const mgrNoParentReq = (await mgrNoParentApply.json()).data.leaveRequest;
      assert.equal(mgrNoParentReq.assignedApproverRole, 'HR_MANAGER');

      const hrApproveMgr = await fetch(`${BASE_URL}/leave/${mgrNoParentReq._id}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(hrApproveMgr.status, 200);

      // HR_MANAGER leave routes strictly to ADMIN
      const hrApply = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: addDays(nextWednesday, 7),
          endDate: addDays(nextWednesday, 7),
          durationType: 'FULL_DAY',
          reason: 'HR personal leave test',
        }),
      });
      assert.equal(hrApply.status, 201);
      const hrReq = (await hrApply.json()).data.leaveRequest;
      assert.equal(hrReq.assignedApproverRole, 'ADMIN');

      // HR self-approval blocked (403 SELF_APPROVAL_FORBIDDEN)
      const hrSelf = await fetch(`${BASE_URL}/leave/${hrReq._id}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(hrSelf.status, 403);
      assert.equal((await hrSelf.json()).error?.code, 'SELF_APPROVAL_FORBIDDEN');

      // Peer HR (hr2) ALSO blocked from approving hr1's leave request (403)
      const hrPeer = await fetch(`${BASE_URL}/leave/${hrReq._id}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr2.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(hrPeer.status, 403);

      // ADMIN approves hr1's leave request cleanly (200)
      const adminApproveHr = await fetch(`${BASE_URL}/leave/${hrReq._id}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(adminApproveHr.status, 200);
      assert.equal((await adminApproveHr.json()).data.leaveRequest.status, 'APPROVED');

      // Peer HR cannot cancel an HR Manager's approved leave (403); ADMIN CAN cancel it (200)
      const peerHrCancel = await fetch(`${BASE_URL}/leave/${hrReq._id}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr2.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ cancellationReason: 'Peer HR cancel attempt' }),
      });
      assert.equal(peerHrCancel.status, 403);

      const adminCancelHr = await fetch(`${BASE_URL}/leave/${hrReq._id}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ cancellationReason: 'Admin cancelled HR approved leave' }),
      });
      assert.equal(adminCancelHr.status, 200);
      assert.equal((await adminCancelHr.json()).data.leaveRequest.status, 'CANCELLED');
    });

    // ------------------------------------------------------------------------
    // Suite 3: Withdrawal, Cancellation, State Transitions & Inactive Approver
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 3: Withdrawal, Cancellation, State Transitions & Inactive Manager Reassignment ---');

    await testCase('Withdrawals, HR/Admin-only cancellations, state integrity & inactive Reporting Manager fallback', async () => {
      const targetDate = addDays(nextWednesday, 14);
      const reqRes = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empWithRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: targetDate,
          endDate: targetDate,
          durationType: 'FULL_DAY',
          reason: 'Testing withdrawal & state rules',
        }),
      });
      assert.equal(reqRes.status, 201);
      const pendingId = (await reqRes.json()).data.leaveRequest._id as string;

      // Other user cannot withdraw
      const otherWithdraw = await fetch(`${BASE_URL}/leave/${pendingId}/withdraw`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empNoRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(otherWithdraw.status, 403);

      // Applicant withdraws pending request (200 WITHDRAWN)
      const selfWithdraw = await fetch(`${BASE_URL}/leave/${pendingId}/withdraw`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empWithRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(selfWithdraw.status, 200);
      assert.equal((await selfWithdraw.json()).data.leaveRequest.status, 'WITHDRAWN');

      // Cannot approve or withdraw a WITHDRAWN request
      const approveWithdrawn = await fetch(`${BASE_URL}/leave/${pendingId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(approveWithdrawn.status, 409);

      // Submit & approve a new request for targetDate, then verify withdraw/cancel restrictions
      const req2Res = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empWithRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'SICK_LEAVE',
          startDate: targetDate,
          endDate: targetDate,
          durationType: 'FULL_DAY',
          reason: 'Re-apply after withdrawal succeeds',
        }),
      });
      assert.equal(req2Res.status, 201);
      const approvedId = (await req2Res.json()).data.leaveRequest._id as string;
      await fetch(`${BASE_URL}/leave/${approvedId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      // Applicant cannot withdraw APPROVED request (409)
      const withdrawApproved = await fetch(`${BASE_URL}/leave/${approvedId}/withdraw`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empWithRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(withdrawApproved.status, 409);

      // Employee & Manager cannot cancel APPROVED leave (403)
      for (const deniedToken of [empWithRm.token, mgr1.token]) {
        const deniedCancel = await fetch(`${BASE_URL}/leave/${approvedId}/cancel`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${deniedToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ cancellationReason: 'Unauthorized cancel attempt' }),
        });
        assert.equal(deniedCancel.status, 403);
      }

      // Cancel missing reason rejected (400)
      const cancelNoReason = await fetch(`${BASE_URL}/leave/${approvedId}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(cancelNoReason.status, 400);

      // HR_MANAGER cancels APPROVED leave (200 CANCELLED)
      const hrCancel = await fetch(`${BASE_URL}/leave/${approvedId}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ cancellationReason: 'Employee resumed duty early' }),
      });
      assert.equal(hrCancel.status, 200);
      assert.equal((await hrCancel.json()).data.leaveRequest.status, 'CANCELLED');

      // Re-cancelling or approving a CANCELLED request fails cleanly (409)
      const recancel = await fetch(`${BASE_URL}/leave/${approvedId}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ cancellationReason: 'Duplicate cancel attempt' }),
      });
      assert.equal(recancel.status, 409);

      // Inactive Reporting Manager fallback check:
      // Create temporary manager + direct report, submit PENDING request, mark temp manager inactive, verify HR routes & logs LEAVE_APPROVER_REASSIGNED without touching profile.reportingManagerId
      const tempMgr = await createTestUser({
        fullName: 'Phase4 Temp Inactive Mgr',
        email: `temp-mgr@${TEST_DOMAIN}`,
        globalRole: 'MANAGER',
      });
      const tempEmp = await createTestUser({
        fullName: 'Phase4 Temp Direct Report',
        email: `temp-emp@${TEST_DOMAIN}`,
        globalRole: 'EMPLOYEE',
        reportingManagerId: tempMgr.userId,
      });

      const tempApply = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tempEmp.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: addDays(targetDate, 7),
          endDate: addDays(targetDate, 7),
          durationType: 'FULL_DAY',
          reason: 'Before manager deactivation',
        }),
      });
      assert.equal(tempApply.status, 201);
      const tempLeaveId = (await tempApply.json()).data.leaveRequest._id as string;

      // Deactivate tempMgr user directly (simulating account deactivation)
      await User.updateOne({ _id: tempMgr.userId }, { $set: { isActive: false } });

      // HR approves -> automatically detects inactive RM, re-routes to HR_MANAGER with audit log, approves cleanly, and keeps EmployeeProfile.reportingManagerId untouched
      const hrApproveFallback = await fetch(`${BASE_URL}/leave/${tempLeaveId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(hrApproveFallback.status, 200);
      assert.equal((await hrApproveFallback.json()).data.leaveRequest.status, 'APPROVED');

      const reassignLogs = await HrAuditLog.find({
        entityId: tempLeaveId,
        action: 'LEAVE_APPROVER_REASSIGNED',
      }).lean();
      assert.equal(reassignLogs.length, 1);

      const unchangedProfile = await EmployeeProfile.findOne({ userId: tempEmp.userId }).lean();
      assert.equal(unchangedProfile?.reportingManagerId?.toString(), tempMgr.userId);
    });

    // ------------------------------------------------------------------------
    // Suite 4: Overlap Rules, Re-apply Unblocking & Concurrent Race Prevention
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 4: Overlap Detection, Non-Blocking Terminal States & Concurrency ---');

    await testCase('Overlapping PENDING/APPROVED blocked (full & half-day), terminal states unblock, concurrent race blocked', async () => {
      const overlapDate1 = findNextWeekday(addDays(todayStr, 25), 2); // upcoming Tuesday
      const overlapDate2 = addDays(overlapDate1, 1); // Wednesday

      // Submit Full Day on overlapDate1..overlapDate2 (PENDING)
      const baseRes = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empNoRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: overlapDate1,
          endDate: overlapDate2,
          durationType: 'FULL_DAY',
          reason: 'Base pending leave for overlap check',
        }),
      });
      assert.equal(baseRes.status, 201);
      const baseId = (await baseRes.json()).data.leaveRequest._id as string;

      // Overlapping Half Day on overlapDate2 while PENDING -> blocked (409)
      const halfOverlap = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empNoRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'SICK_LEAVE',
          startDate: overlapDate2,
          endDate: overlapDate2,
          durationType: 'HALF_DAY',
          reason: 'Half-day overlapping pending full-day',
        }),
      });
      assert.equal(halfOverlap.status, 409);

      // Approve base leave -> overlapping full day still blocked (409)
      await fetch(`${BASE_URL}/leave/${baseId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      const appOverlap = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empNoRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: overlapDate1,
          endDate: overlapDate1,
          durationType: 'FULL_DAY',
          reason: 'Overlapping approved request',
        }),
      });
      assert.equal(appOverlap.status, 409);

      // Cancel approved base -> re-apply succeeds!
      await fetch(`${BASE_URL}/leave/${baseId}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ cancellationReason: 'Cancelled to retest overlap unblocking' }),
      });

      // Concurrent duplicate overlapping submissions -> strictly [201, 409], only 1 active document!
      const raceDate = findNextWeekday(addDays(todayStr, 35), 4); // upcoming Thursday
      const [raceA, raceB] = await Promise.all([
        fetch(`${BASE_URL}/leave`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${empNoRm.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            leaveType: 'CASUAL_LEAVE',
            startDate: raceDate,
            endDate: raceDate,
            durationType: 'FULL_DAY',
            reason: 'Concurrent race submission A',
          }),
        }),
        fetch(`${BASE_URL}/leave`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${empNoRm.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            leaveType: 'SICK_LEAVE',
            startDate: raceDate,
            endDate: raceDate,
            durationType: 'HALF_DAY',
            reason: 'Concurrent race submission B',
          }),
        }),
      ]);
      assert.deepEqual([raceA.status, raceB.status].sort(), [201, 409]);

      const activeRaceCount = await LeaveRequest.countDocuments({
        employeeId: empNoRm.userId,
        startDate: raceDate,
        status: { $in: ['PENDING', 'APPROVED'] },
      });
      assert.equal(activeRaceCount, 1);

      // Reject -> resubmit -> overriding old REJECTED back to APPROVED fails with 409 overlap!
      const rejFirstRes = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empNoRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: overlapDate1,
          endDate: overlapDate1,
          durationType: 'FULL_DAY',
          reason: 'Initially rejected then replaced',
        }),
      });
      assert.equal(rejFirstRes.status, 201);
      const rejFirstId = (await rejFirstRes.json()).data.leaveRequest._id as string;

      await fetch(`${BASE_URL}/leave/${rejFirstId}/reject`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ rejectionReason: 'Rejected initially by HR' }),
      });

      const replacementRes = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empNoRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'SICK_LEAVE',
          startDate: overlapDate1,
          endDate: overlapDate1,
          durationType: 'FULL_DAY',
          reason: 'Replacement request after rejection',
        }),
      });
      assert.equal(replacementRes.status, 201);
      const replacementId = (await replacementRes.json()).data.leaveRequest._id as string;

      // Also test Admin override on rejFirstId fails cleanly (409) because replacementId holds active PENDING overlap
      const conflictOverride = await fetch(`${BASE_URL}/leave/${rejFirstId}/override`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision: 'APPROVED',
          overrideReason: 'Attempt conflicting override to approved',
        }),
      });
      assert.equal(conflictOverride.status, 409);
      assert.ok(replacementId.length > 0);
    });

    // ------------------------------------------------------------------------
    // Suite 5: Attendance Integration & Authorization / Security Verification
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 5: Attendance Absence Integration, Authorization & HR Audit Integrity ---');

    await testCase('Only APPROVED leave prevents auto-absent; PENDING/REJECTED/CANCELLED/WITHDRAWN still mark ABSENT', async () => {
      // Ensure todayStr is treated as a configured working day and NOT a holiday for deterministic today run
      await AttendanceSettings.updateOne(
        { key: 'DEFAULT' },
        { $set: { workingDays: [0, 1, 2, 3, 4, 5, 6] } }
      );
      await CompanyHoliday.deleteOne({ date: todayStr });

      const submitToday = async (token: string, reason: string) => {
        const res = await fetch(`${BASE_URL}/leave`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            leaveType: 'CASUAL_LEAVE',
            startDate: todayStr,
            endDate: todayStr,
            durationType: 'FULL_DAY',
            reason,
          }),
        });
        assert.equal(res.status, 201);
        return (await res.json()).data.leaveRequest._id as string;
      };

      const appId = await submitToday(empApprovedToday.token, 'Approved today attendance check');
      await fetch(`${BASE_URL}/leave/${appId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      await submitToday(empPendingToday.token, 'Pending today still auto-absent');

      const rejId = await submitToday(empRejectedToday.token, 'Rejected today still auto-absent');
      await fetch(`${BASE_URL}/leave/${rejId}/reject`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ rejectionReason: 'Rejected for attendance check' }),
      });

      const canId = await submitToday(empCancelledToday.token, 'Cancelled today still auto-absent');
      await fetch(`${BASE_URL}/leave/${canId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      await fetch(`${BASE_URL}/leave/${canId}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ cancellationReason: 'Cancelled for attendance check' }),
      });

      const witId = await submitToday(empWithdrawnToday.token, 'Withdrawn today still auto-absent');
      await fetch(`${BASE_URL}/leave/${witId}/withdraw`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empWithdrawnToday.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      // Run auto-absent simulated after closing time today (23:00 IST)
      await runAutoAbsentMarking({
        targetDate: todayStr,
        now: localDateTimeToUtcDate(todayStr, 'Asia/Kolkata', '23:00'),
        actorId: adminUser._id,
        enforceClosingTimeForToday: true,
      });

      const [recApp, recPen, recRej, recCan, recWit] = await Promise.all([
        Attendance.findOne({ employeeId: empApprovedToday.userId, attendanceDate: todayStr }).lean(),
        Attendance.findOne({ employeeId: empPendingToday.userId, attendanceDate: todayStr }).lean(),
        Attendance.findOne({ employeeId: empRejectedToday.userId, attendanceDate: todayStr }).lean(),
        Attendance.findOne({ employeeId: empCancelledToday.userId, attendanceDate: todayStr }).lean(),
        Attendance.findOne({ employeeId: empWithdrawnToday.userId, attendanceDate: todayStr }).lean(),
      ]);

      assert.equal(recApp, null, 'Employee on APPROVED leave MUST NOT be marked ABSENT');
      assert.equal(recPen?.status, 'ABSENT', 'PENDING leave must NOT suppress auto-absent');
      assert.equal(recRej?.status, 'ABSENT', 'REJECTED leave must NOT suppress auto-absent');
      assert.equal(recCan?.status, 'ABSENT', 'CANCELLED leave must NOT suppress auto-absent');
      assert.equal(recWit?.status, 'ABSENT', 'WITHDRAWN leave must NOT suppress auto-absent');

      // Weekly offs and CompanyHolidays continue to be excluded by auto-absent scheduler
      await AttendanceSettings.updateOne(
        { key: 'DEFAULT' },
        { $set: { workingDays: [1, 2, 3, 4, 5] } }
      );
      const sundayRes = await runAutoAbsentMarking({
        targetDate: nextSunday,
        now: localDateTimeToUtcDate(nextSunday, 'Asia/Kolkata', '23:00'),
        enforceClosingTimeForToday: true,
      });
      assert.equal(sundayRes.skippedReason, 'WEEKLY_OFF_DAY');

      const mondayHolRes = await runAutoAbsentMarking({
        targetDate: nextMonday,
        now: localDateTimeToUtcDate(nextMonday, 'Asia/Kolkata', '23:00'),
        enforceClosingTimeForToday: true,
      });
      assert.equal(mondayHolRes.skippedReason, 'COMPANY_HOLIDAY');
    });

    await testCase('Strict IDOR, anti-oracle, scope visibility & HrAuditLog isolation enforced', async () => {
      const empMyRes = await fetch(`${BASE_URL}/leave/me`, {
        headers: { Authorization: `Bearer ${empWithRm.token}` },
      });
      const empLeaveId = (await empMyRes.json()).data.leaveRequests[0]._id as string;

      // Another employee cannot inspect empWithRm's request ID OR nonexistent ID (both 403 anti-oracle)
      const empIdor = await fetch(`${BASE_URL}/leave/${empLeaveId}`, {
        headers: { Authorization: `Bearer ${empNoRm.token}` },
      });
      assert.equal(empIdor.status, 403);

      const fakeObjectId = new mongoose.Types.ObjectId().toString();
      const empNonexistent = await fetch(`${BASE_URL}/leave/${fakeObjectId}`, {
        headers: { Authorization: `Bearer ${empNoRm.token}` },
      });
      assert.equal(empNonexistent.status, 403);

      // Admin/HR gets 404 for nonexistent ObjectId
      const hrNonexistent = await fetch(`${BASE_URL}/leave/${fakeObjectId}`, {
        headers: { Authorization: `Bearer ${hr1.token}` },
      });
      assert.equal(hrNonexistent.status, 404);

      // Self-service /leave/me?employeeId=other rejected (403)
      const empQuerySpoof = await fetch(`${BASE_URL}/leave/me?employeeId=${empNoRm.userId}`, {
        headers: { Authorization: `Bearer ${empWithRm.token}` },
      });
      assert.equal(empQuerySpoof.status, 403);

      // Manager GET /leave returns direct reports ONLY (never empProjectOnly) & blocks unauthorized employeeId filter
      const mgrList = await fetch(`${BASE_URL}/leave?limit=100`, {
        headers: { Authorization: `Bearer ${mgr1.token}` },
      });
      assert.equal(mgrList.status, 200);
      const mgrIds = (await mgrList.json()).data.leaveRequests.map((r: any) => r.employeeId);
      assert.ok(mgrIds.includes(empWithRm.userId));
      assert.ok(!mgrIds.includes(empProjectOnly.userId), 'Project member must not leak to Manager leave list');
      assert.ok(!mgrIds.includes(empOtherRm.userId), 'Other manager direct report must not leak');

      const mgrIdor = await fetch(`${BASE_URL}/leave?employeeId=${empProjectOnly.userId}`, {
        headers: { Authorization: `Bearer ${mgr1.token}` },
      });
      assert.equal(mgrIdor.status, 403);

      // Employee blocked from GET /leave & GET /leave/pending
      assert.equal(
        (await fetch(`${BASE_URL}/leave`, { headers: { Authorization: `Bearer ${empWithRm.token}` } })).status,
        403
      );
      assert.equal(
        (await fetch(`${BASE_URL}/leave/pending`, { headers: { Authorization: `Bearer ${empWithRm.token}` } })).status,
        403
      );

      // HR & Admin see organization-wide eligible records
      const hrOrgRes = await fetch(`${BASE_URL}/leave?limit=100`, {
        headers: { Authorization: `Bearer ${hr1.token}` },
      });
      assert.equal(hrOrgRes.status, 200);
      assert.ok((await hrOrgRes.json()).data.leaveRequests.length >= 6);

      // Audit logs captured all lifecycle actions inside HrAuditLog and NEVER inside project ActivityLog
      const leaveActions = await HrAuditLog.distinct('action', {
        entityType: 'LEAVE_REQUEST',
      });
      for (const expectedAction of [
        'LEAVE_REQUEST_SUBMITTED',
        'LEAVE_REQUEST_APPROVED',
        'LEAVE_REQUEST_REJECTED',
        'LEAVE_DECISION_OVERRIDDEN',
        'LEAVE_REQUEST_WITHDRAWN',
        'LEAVE_APPROVED_CANCELLED',
        'LEAVE_APPROVER_REASSIGNED',
      ] as const) {
        assert.ok(leaveActions.includes(expectedAction), `Missing HrAuditLog action: ${expectedAction}`);
      }
      const projectLeaveLogs = await ActivityLog.countDocuments({
        projectId: projId,
        action: /^LEAVE_/,
      });
      assert.equal(projectLeaveLogs, 0);
    });

    // ------------------------------------------------------------------------
    // Suite 6: Phase 4.1 — Historical eligibleDates & Config Change Hardening
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 6: Phase 4.1 Leave & Attendance Integration Hardening ---');

    const anchorBase = addDays(todayStr, 50);
    const friA = findNextWeekday(anchorBase, 5);
    const satA = addDays(friA, 1);
    const monA = addDays(friA, 3);

    const friB = addDays(friA, 7);
    const satB = addDays(friB, 1);

    const friC = addDays(friA, 14);
    const monC = addDays(friC, 3);
    const tueC = addDays(friC, 4);

    const thuE = addDays(friA, 20);

    await testCase('Scenario A: Making weekly-off Saturday a working day later does NOT exempt approved Fri-Mon leave', async () => {
      // 1. Saturday is non-working (Mon-Fri)
      const setMonFri = await fetch(`${BASE_URL}/attendance/settings`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          officeStartTime: '09:30',
          officeEndTime: '18:30',
          workingDays: [1, 2, 3, 4, 5],
          timezone: 'Asia/Kolkata',
        }),
      });
      assert.equal(setMonFri.status, 200);

      // 2. Apply & approve Fri..Mon leave
      const applyRes = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empWithRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: friA,
          endDate: monA,
          durationType: 'FULL_DAY',
          reason: 'Scenario A Fri through Mon leave',
        }),
      });
      assert.equal(applyRes.status, 201);
      const leaveA = (await applyRes.json()).data.leaveRequest;
      assert.deepEqual(leaveA.eligibleDates, [friA, monA]);
      assert.ok(!leaveA.eligibleDates.includes(satA));

      const appRes = await fetch(`${BASE_URL}/leave/${leaveA._id}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(appRes.status, 200);

      // 3. Reconfigure Saturday as a working day
      const addSatRes = await fetch(`${BASE_URL}/attendance/settings`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          officeStartTime: '09:30',
          officeEndTime: '18:30',
          workingDays: [1, 2, 3, 4, 5, 6],
          timezone: 'Asia/Kolkata',
        }),
      });
      assert.equal(addSatRes.status, 200);

      // 4. Run auto-absent on satA -> MUST mark ABSENT because satA is NOT in eligibleDates!
      await runAutoAbsentMarking({
        targetDate: satA,
        now: localDateTimeToUtcDate(satA, 'Asia/Kolkata', '23:00'),
        actorId: adminUser._id,
        enforceClosingTimeForToday: true,
      });

      const satAttendance = await Attendance.findOne({
        employeeId: empWithRm.userId,
        attendanceDate: satA,
      }).lean();
      assert.equal(satAttendance?.status, 'ABSENT');
      assert.equal(satAttendance?.source, 'AUTO_ABSENT');

      const savedLeaveA = await LeaveRequest.findById(leaveA._id).lean();
      assert.deepEqual(savedLeaveA?.eligibleDates, [friA, monA]);
    });

    await testCase('Scenario B: Turning working Saturday into weekly-off preserves historical eligibleDates', async () => {
      // 1. Saturday is currently a working day ([1..6]) -> submit & approve Fri..Sat leave
      const applyRes = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empNoRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'SICK_LEAVE',
          startDate: friB,
          endDate: satB,
          durationType: 'FULL_DAY',
          reason: 'Scenario B Sat working day leave',
        }),
      });
      assert.equal(applyRes.status, 201);
      const leaveB = (await applyRes.json()).data.leaveRequest;
      assert.deepEqual(leaveB.eligibleDates, [friB, satB]);
      assert.equal(leaveB.totalLeaveDays, 2);

      const appRes = await fetch(`${BASE_URL}/leave/${leaveB._id}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(appRes.status, 200);

      // 2. Change settings so Saturday is weekly off ([1..5])
      const removeSatRes = await fetch(`${BASE_URL}/attendance/settings`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          officeStartTime: '09:30',
          officeEndTime: '18:30',
          workingDays: [1, 2, 3, 4, 5],
          timezone: 'Asia/Kolkata',
        }),
      });
      assert.equal(removeSatRes.status, 200);

      // 3. Historical leave keeps original eligibleDates and totalLeaveDays
      const savedLeaveB = await LeaveRequest.findById(leaveB._id).lean();
      assert.deepEqual(savedLeaveB?.eligibleDates, [friB, satB]);
      assert.equal(savedLeaveB?.totalLeaveDays, 2);

      // 4. Attendance respects current settings: satB skips as WEEKLY_OFF_DAY; friB skips empNoRm via approved leave
      const satRun = await runAutoAbsentMarking({
        targetDate: satB,
        now: localDateTimeToUtcDate(satB, 'Asia/Kolkata', '23:00'),
        actorId: adminUser._id,
        enforceClosingTimeForToday: true,
      });
      assert.equal(satRun.skippedReason, 'WEEKLY_OFF_DAY');

      await runAutoAbsentMarking({
        targetDate: friB,
        now: localDateTimeToUtcDate(friB, 'Asia/Kolkata', '23:00'),
        actorId: adminUser._id,
        enforceClosingTimeForToday: true,
      });
      const friRec = await Attendance.findOne({
        employeeId: empNoRm.userId,
        attendanceDate: friB,
      }).lean();
      assert.equal(friRec, null);
    });

    await testCase('Scenario C & D: Deleting a CompanyHoliday does NOT turn it into approved leave; eligibleDates still suppress normal days', async () => {
      // 1. Add holiday on monC
      const holCRes = await fetch(`${BASE_URL}/attendance/holidays`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: monC,
          name: 'P4 Test Scenario C Holiday',
          description: 'Temporary holiday before deletion test',
        }),
      });
      assert.equal(holCRes.status, 201);
      const holCId = (await holCRes.json()).data.holiday._id as string;

      // 2. Approve leave Fri..Tue spanning monC holiday -> monC excluded!
      const applyCRes = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empOtherRm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: friC,
          endDate: tueC,
          durationType: 'FULL_DAY',
          reason: 'Scenario C holiday deletion check',
        }),
      });
      assert.equal(applyCRes.status, 201);
      const leaveC = (await applyCRes.json()).data.leaveRequest;
      assert.deepEqual(leaveC.eligibleDates, [friC, tueC]);
      assert.ok(!leaveC.eligibleDates.includes(monC));

      const appCRes = await fetch(`${BASE_URL}/leave/${leaveC._id}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr2NoParent.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(appCRes.status, 200);

      // 3. Delete the holiday on monC
      const delHolRes = await fetch(`${BASE_URL}/attendance/holidays/${holCId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${hr1.token}` },
      });
      assert.equal(delHolRes.status, 200);

      // Leave keeps historical eligibleDates [friC, tueC]
      const savedLeaveC = await LeaveRequest.findById(leaveC._id).lean();
      assert.deepEqual(savedLeaveC?.eligibleDates, [friC, tueC]);

      // 4. Auto-absent on deleted holiday monC MUST mark empOtherRm ABSENT (not suppressed!)
      await runAutoAbsentMarking({
        targetDate: monC,
        now: localDateTimeToUtcDate(monC, 'Asia/Kolkata', '23:00'),
        actorId: adminUser._id,
        enforceClosingTimeForToday: true,
      });
      const monAtt = await Attendance.findOne({
        employeeId: empOtherRm.userId,
        attendanceDate: monC,
      }).lean();
      assert.equal(monAtt?.status, 'ABSENT');

      // 5. Scenario D: Normal approved dates friC & tueC DO suppress ABSENT for empOtherRm, while control empNoRm is marked ABSENT
      await runAutoAbsentMarking({
        targetDate: friC,
        now: localDateTimeToUtcDate(friC, 'Asia/Kolkata', '23:00'),
        actorId: adminUser._id,
        enforceClosingTimeForToday: true,
      });
      await runAutoAbsentMarking({
        targetDate: tueC,
        now: localDateTimeToUtcDate(tueC, 'Asia/Kolkata', '23:00'),
        actorId: adminUser._id,
        enforceClosingTimeForToday: true,
      });

      assert.equal(
        await Attendance.findOne({ employeeId: empOtherRm.userId, attendanceDate: friC }).lean(),
        null
      );
      assert.equal(
        await Attendance.findOne({ employeeId: empOtherRm.userId, attendanceDate: tueC }).lean(),
        null
      );
      assert.equal(
        (await Attendance.findOne({ employeeId: empNoRm.userId, attendanceDate: friC }).lean())?.status,
        'ABSENT'
      );
      assert.equal(
        (await Attendance.findOne({ employeeId: empNoRm.userId, attendanceDate: tueC }).lean())?.status,
        'ABSENT'
      );
    });

    await testCase('Scenario E: Cancelled approved leave removes suppression, half-day & malformed records behave safely, and index exists', async () => {
      // Dedicated approved->cancelled employee on thuE
      const empCancelE = await createTestUser({
        fullName: 'Phase4 Cancel Removal User',
        email: `emp-can-e@${TEST_DOMAIN}`,
        globalRole: 'EMPLOYEE',
        reportingManagerId: mgr1.userId,
      });
      const empHalfE = await createTestUser({
        fullName: 'Phase4 HalfDay Inspection User',
        email: `emp-half-e@${TEST_DOMAIN}`,
        globalRole: 'EMPLOYEE',
        reportingManagerId: mgr1.userId,
      });
      const empMalformed = await createTestUser({
        fullName: 'Phase4 Malformed Historical User',
        email: `emp-mal-e@${TEST_DOMAIN}`,
        globalRole: 'EMPLOYEE',
        reportingManagerId: mgr1.userId,
      });

      // Apply & approve then cancel empCancelE
      const cApply = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empCancelE.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'CASUAL_LEAVE',
          startDate: thuE,
          endDate: thuE,
          durationType: 'FULL_DAY',
          reason: 'Approved then cancelled before thuE',
        }),
      });
      assert.equal(cApply.status, 201);
      const cId = (await cApply.json()).data.leaveRequest._id as string;

      await fetch(`${BASE_URL}/leave/${cId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const cCancelRes = await fetch(`${BASE_URL}/leave/${cId}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ cancellationReason: 'Cancelled prior to leave day' }),
      });
      assert.equal(cCancelRes.status, 200);

      // Apply & approve HALF_DAY for empHalfE on thuE
      const hApply = await fetch(`${BASE_URL}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empHalfE.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaveType: 'SICK_LEAVE',
          startDate: thuE,
          endDate: thuE,
          durationType: 'HALF_DAY',
          reason: 'Approved half-day observation check',
        }),
      });
      assert.equal(hApply.status, 201);
      const hId = (await hApply.json()).data.leaveRequest._id as string;
      await fetch(`${BASE_URL}/leave/${hId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      // Insert a malformed historical APPROVED LeaveRequest with empty eligibleDates directly into DB
      await LeaveRequest.collection.insertOne({
        employeeId: new mongoose.Types.ObjectId(empMalformed.userId),
        applicantRole: 'EMPLOYEE',
        leaveType: 'CASUAL_LEAVE',
        startDate: thuE,
        endDate: thuE,
        durationType: 'FULL_DAY',
        totalLeaveDays: 1,
        eligibleDates: [],
        scheduleSnapshot: { timezone: 'Asia/Kolkata', workingDays: [1, 2, 3, 4, 5] },
        reason: 'Malformed empty eligibleDates record',
        status: 'APPROVED',
        isActiveOverlap: false,
        assignedApproverId: null,
        assignedApproverRole: 'HR_MANAGER',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await runAutoAbsentMarking({
        targetDate: thuE,
        now: localDateTimeToUtcDate(thuE, 'Asia/Kolkata', '23:00'),
        actorId: adminUser._id,
        enforceClosingTimeForToday: true,
      });

      // Cancelled leave suppression is removed -> ABSENT
      assert.equal(
        (await Attendance.findOne({ employeeId: empCancelE.userId, attendanceDate: thuE }).lean())
          ?.status,
        'ABSENT'
      );
      // Malformed record with empty eligibleDates does NOT falsely match via startDate/endDate -> ABSENT
      assert.equal(
        (await Attendance.findOne({ employeeId: empMalformed.userId, attendanceDate: thuE }).lean())
          ?.status,
        'ABSENT'
      );
      // Approved HALF_DAY currently suppresses entire day's auto-ABSENT marking
      assert.equal(
        await Attendance.findOne({ employeeId: empHalfE.userId, attendanceDate: thuE }).lean(),
        null
      );

      // Verify { status: 1, eligibleDates: 1 } index exists on LeaveRequest
      await LeaveRequest.createIndexes();
      const indexes = await LeaveRequest.collection.indexes();
      assert.ok(
        indexes.some(
          (idx) =>
            idx.key &&
            (idx.key as Record<string, number>).status === 1 &&
            (idx.key as Record<string, number>).eligibleDates === 1
        ),
        'Expected { status: 1, eligibleDates: 1 } index on LeaveRequest'
      );
    });

    console.log('\n================================================================');
    console.log(`Phase 4 Leave Management Test Summary: ${passed} Passed, ${failed} Failed`);
    console.log('================================================================\n');

    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await cleanup();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await disconnectDatabase().catch(() => {});
  }
}

runTests().catch((err) => {
  console.error('❌ Phase 4 leave management test suite crashed:', err);
  process.exit(1);
});
