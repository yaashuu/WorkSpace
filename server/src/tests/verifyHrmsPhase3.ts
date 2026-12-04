process.env.NODE_ENV = 'test';

import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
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
import { AttendanceCorrectionRequest } from '../models/AttendanceCorrectionRequest';
import { hashPassword } from '../utils/password';
import { signToken } from '../utils/jwt';
import {
  calculateAttendanceMetrics,
  getDefaultExportMonth,
  getLocalDateString,
  localDateTimeToUtcDate,
} from '../utils/attendanceTime';
import { runAutoAbsentMarking } from '../services/attendanceService';

const TEST_PORT = 5083;
const BASE_URL = `http://localhost:${TEST_PORT}/api/v1`;
const TEST_DOMAIN = 'hrms-p3-test.com';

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

async function cleanup() {
  assertTestDatabaseConnection();
  const users = await User.find({ email: new RegExp(`@${TEST_DOMAIN}$`, 'i') }).select('_id');
  const userIds = users.map((u) => u._id);
  const projects = await Project.find({ key: /^P3HR/ }).select('_id');
  const projectIds = projects.map((p) => p._id);

  await AttendanceCorrectionRequest.deleteMany({
    employeeId: { $in: userIds },
  });
  await Attendance.deleteMany({
    employeeId: { $in: userIds },
  });
  await CompanyHoliday.deleteMany({
    name: /^P3 Test/,
  });
  // Restore default AttendanceSettings cleanly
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
  console.log('WorkSpace Phase 3 — Attendance Management Verification');
  console.log('================================================================\n');

  await connectTestDatabase();
  assertTestDatabaseConnection();
  await cleanup();

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(TEST_PORT, () => resolve()));
  console.log(`Test HTTP server listening on ${BASE_URL}\n`);

  try {
    const pwdHash = await hashPassword('Phase3Pass123!');

    const adminUser = await User.create({
      email: `admin@${TEST_DOMAIN}`,
      fullName: 'Phase3 Admin',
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
      isActive?: boolean;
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
      if (payload.isActive === false) {
        await fetch(`${BASE_URL}/employees/${userId}`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ isActive: false }),
        });
      }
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

    const hr = await createTestUser({
      fullName: 'Phase3 HR Manager',
      email: `hr@${TEST_DOMAIN}`,
      globalRole: 'HR_MANAGER',
    });
    const mgr = await createTestUser({
      fullName: 'Phase3 Reporting Manager',
      email: `mgr@${TEST_DOMAIN}`,
      globalRole: 'MANAGER',
    });
    const empDirect = await createTestUser({
      fullName: 'Phase3 Direct Employee',
      email: `emp-direct@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: mgr.userId,
    });
    const empProjOnly = await createTestUser({
      fullName: 'Phase3 ProjectOnly Employee',
      email: `emp-projonly@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: null,
    });
    const empConcurrent = await createTestUser({
      fullName: 'Phase3 Concurrent Employee',
      email: `emp-concurrent@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: mgr.userId,
    });
    const empAbsentTarget = await createTestUser({
      fullName: 'Phase3 Absent Target',
      email: `emp-absent@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: mgr.userId,
    });
    const empInactive = await createTestUser({
      fullName: 'Phase3 Inactive Employee',
      email: `emp-inactive@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: mgr.userId,
      isActive: false,
    });

    // Create project managed by mgr with empProjOnly as member (NOT direct report)
    const projRes = await fetch(`${BASE_URL}/projects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Phase3 Scoped Project',
        key: 'P3HRPROJ',
        primaryManagerId: mgr.userId,
      }),
    });
    assert.equal(projRes.status, 201);
    const projId = (await projRes.json()).data.project._id as string;
    await ProjectMembership.create({
      projectId: projId,
      userId: empProjOnly.userId,
      role: 'MEMBER',
      status: 'ACTIVE',
    });

    // ------------------------------------------------------------------------
    // Suite 1: Attendance Status & Timezone Calculation Unit/Boundary Checks
    // ------------------------------------------------------------------------
    console.log('--- Suite 1: Attendance Calculation, Grace Period & Timezone Boundaries ---');

    await testCase('Timezone date conversion uses Asia/Kolkata local date across UTC midnight boundaries', async () => {
      // 2026-12-03 18:45 UTC = 2026-12-04 00:15 Asia/Kolkata (+05:30)
      const utcCross = new Date('2026-12-03T18:45:00.000Z');
      assert.equal(getLocalDateString(utcCross, 'Asia/Kolkata'), '2026-12-04');
      assert.equal(getLocalDateString(new Date('2026-12-03T18:00:00.000Z'), 'Asia/Kolkata'), '2026-12-03');
    });

    await testCase('15-minute grace boundary, 50% half-day boundary, and late + half-day coexistence', async () => {
      const schedule = {
        timezone: 'Asia/Kolkata',
        officeStartTime: '09:30',
        officeEndTime: '18:30',
        gracePeriodMinutes: 15,
        scheduledDurationMinutes: 540, // 9h; 50% = 270 mins (4h 30m)
      };
      const dateStr = '2026-12-01';

      // Within 15m grace (exact 09:45:00) & >= 50% (09:45 -> 18:30 = 525m) => PRESENT, isLate=false
      const exactGraceMetrics = calculateAttendanceMetrics({
        attendanceDate: dateStr,
        checkInTime: localDateTimeToUtcDate(dateStr, 'Asia/Kolkata', '09:45', 0),
        checkOutTime: localDateTimeToUtcDate(dateStr, 'Asia/Kolkata', '18:30', 0),
        schedule,
      });
      assert.equal(exactGraceMetrics.isLate, false);
      assert.equal(exactGraceMetrics.isHalfDay, false);
      assert.equal(exactGraceMetrics.status, 'PRESENT');
      assert.equal(exactGraceMetrics.workingDurationMinutes, 525);

      // 1 second past grace (09:45:01) & >= 50% => LATE, isLate=true
      const pastGraceMetrics = calculateAttendanceMetrics({
        attendanceDate: dateStr,
        checkInTime: localDateTimeToUtcDate(dateStr, 'Asia/Kolkata', '09:45', 1),
        checkOutTime: localDateTimeToUtcDate(dateStr, 'Asia/Kolkata', '18:30', 0),
        schedule,
      });
      assert.equal(pastGraceMetrics.isLate, true);
      assert.equal(pastGraceMetrics.isHalfDay, false);
      assert.equal(pastGraceMetrics.status, 'LATE');

      // Exact 50% boundary (270 mins: 09:30 -> 14:00) => NOT half-day => PRESENT
      const exactHalfMetrics = calculateAttendanceMetrics({
        attendanceDate: dateStr,
        checkInTime: localDateTimeToUtcDate(dateStr, 'Asia/Kolkata', '09:30', 0),
        checkOutTime: localDateTimeToUtcDate(dateStr, 'Asia/Kolkata', '14:00', 0),
        schedule,
      });
      assert.equal(exactHalfMetrics.workingDurationMinutes, 270);
      assert.equal(exactHalfMetrics.isHalfDay, false);
      assert.equal(exactHalfMetrics.status, 'PRESENT');

      // Below 50% boundary (269 mins: 09:30 -> 13:59) => HALF_DAY
      const belowHalfMetrics = calculateAttendanceMetrics({
        attendanceDate: dateStr,
        checkInTime: localDateTimeToUtcDate(dateStr, 'Asia/Kolkata', '09:30', 0),
        checkOutTime: localDateTimeToUtcDate(dateStr, 'Asia/Kolkata', '13:59', 0),
        schedule,
      });
      assert.equal(belowHalfMetrics.workingDurationMinutes, 269);
      assert.equal(belowHalfMetrics.isHalfDay, true);
      assert.equal(belowHalfMetrics.isLate, false);
      assert.equal(belowHalfMetrics.status, 'HALF_DAY');

      // Late + Half-Day coexistence (10:15 -> 13:15 = 180 mins < 270 mins, checkIn > 09:45)
      const lateAndHalfMetrics = calculateAttendanceMetrics({
        attendanceDate: dateStr,
        checkInTime: localDateTimeToUtcDate(dateStr, 'Asia/Kolkata', '10:15', 0),
        checkOutTime: localDateTimeToUtcDate(dateStr, 'Asia/Kolkata', '13:15', 0),
        schedule,
      });
      assert.equal(lateAndHalfMetrics.isLate, true);
      assert.equal(lateAndHalfMetrics.isHalfDay, true);
      assert.equal(lateAndHalfMetrics.status, 'HALF_DAY');
    });

    // ------------------------------------------------------------------------
    // Suite 2: Check-In / Check-Out Lifecycle, Timestamp Spoofing & Concurrency
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 2: Check-In, Check-Out & Duplicate Concurrency Prevention ---');

    await testCase('Check-out before check-in fails; check-in rejects spoofed timestamps and duplicate check-ins; check-out calculates duration', async () => {
      // Check-out without check-in rejected
      const noCheckInOutRes = await fetch(`${BASE_URL}/attendance/check-out`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empDirect.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(noCheckInOutRes.status, 400);
      assert.equal((await noCheckInOutRes.json()).error?.code, 'CHECKIN_REQUIRED');

      // Spoofed timestamp / status on check-in rejected by .strict()
      const spoofRes = await fetch(`${BASE_URL}/attendance/check-in`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empDirect.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          checkInTime: '2026-01-01T00:00:00.000Z',
          workingDurationMinutes: 999,
          status: 'PRESENT',
        }),
      });
      assert.equal(spoofRes.status, 400);
      assert.equal((await spoofRes.json()).error?.code, 'VALIDATION_ERROR');

      // Valid check-in
      const checkInRes = await fetch(`${BASE_URL}/attendance/check-in`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empDirect.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(checkInRes.status, 201);
      const checkInBody = await checkInRes.json();
      assert.equal(checkInBody.data.record.isIncomplete, true);
      assert.ok(checkInBody.data.record.checkInTime);
      assert.equal(checkInBody.data.record.checkOutTime, null);

      // Duplicate check-in rejected
      const dupInRes = await fetch(`${BASE_URL}/attendance/check-in`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empDirect.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(dupInRes.status, 409);
      assert.equal((await dupInRes.json()).error?.code, 'ALREADY_CHECKED_IN');

      // Adjust checkInTime back by 5 hours directly in DB to verify deterministic 300-min duration calculation on check-out
      const fiveHoursAgo = new Date(Date.now() - 5 * 60 * 60 * 1000);
      await Attendance.updateOne(
        { _id: checkInBody.data.record._id },
        { $set: { checkInTime: fiveHoursAgo } }
      );

      // Valid check-out
      const checkOutRes = await fetch(`${BASE_URL}/attendance/check-out`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empDirect.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(checkOutRes.status, 200);
      const checkOutBody = await checkOutRes.json();
      assert.equal(checkOutBody.data.record.isIncomplete, false);
      assert.ok(
        checkOutBody.data.record.workingDurationMinutes >= 299 &&
          checkOutBody.data.record.workingDurationMinutes <= 301,
        `Expected ~300 working minutes, got ${checkOutBody.data.record.workingDurationMinutes}`
      );

      // Duplicate check-out rejected
      const dupOutRes = await fetch(`${BASE_URL}/attendance/check-out`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empDirect.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(dupOutRes.status, 409);
      assert.equal((await dupOutRes.json()).error?.code, 'ALREADY_CHECKED_OUT');
    });

    await testCase('Concurrent check-in and check-out requests never create duplicates', async () => {
      const [r1, r2] = await Promise.all([
        fetch(`${BASE_URL}/attendance/check-in`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${empConcurrent.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }),
        fetch(`${BASE_URL}/attendance/check-in`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${empConcurrent.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }),
      ]);
      const statusesIn = [r1.status, r2.status].sort();
      assert.deepEqual(statusesIn, [201, 409]);

      const todayStr = getLocalDateString(new Date(), 'Asia/Kolkata');
      const count = await Attendance.countDocuments({
        employeeId: empConcurrent.userId,
        attendanceDate: todayStr,
      });
      assert.equal(count, 1, 'Exactly one attendance document must exist for employee/day');

      // Concurrent check-outs
      const [o1, o2] = await Promise.all([
        fetch(`${BASE_URL}/attendance/check-out`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${empConcurrent.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }),
        fetch(`${BASE_URL}/attendance/check-out`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${empConcurrent.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }),
      ]);
      const statusesOut = [o1.status, o2.status].sort();
      assert.deepEqual(statusesOut, [200, 409]);
    });

    // ------------------------------------------------------------------------
    // Suite 3: Settings, Historical Snapshot Preservation, Holidays & Auto-Absent
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 3: Settings Validation, Holidays & Auto-Absent Idempotency ---');

    await testCase('Attendance settings validation, fixed 15m grace, and historical snapshot preservation', async () => {
      // Closing before start rejected
      const badTimeRes = await fetch(`${BASE_URL}/attendance/settings`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          officeStartTime: '18:00',
          officeEndTime: '09:00',
          workingDays: [1, 2, 3, 4, 5],
        }),
      });
      assert.equal(badTimeRes.status, 400);

      // Empty workingDays rejected
      const noDaysRes = await fetch(`${BASE_URL}/attendance/settings`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${hr.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          officeStartTime: '09:00',
          officeEndTime: '18:00',
          workingDays: [],
        }),
      });
      assert.equal(noDaysRes.status, 400);

      // Modifying gracePeriodMinutes rejected by .strict()
      const graceAttemptRes = await fetch(`${BASE_URL}/attendance/settings`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          officeStartTime: '09:00',
          officeEndTime: '18:00',
          workingDays: [1, 2, 3, 4, 5],
          gracePeriodMinutes: 60,
        }),
      });
      assert.equal(graceAttemptRes.status, 400);

      // Update settings validly via HR_MANAGER
      const okSetRes = await fetch(`${BASE_URL}/attendance/settings`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${hr.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          officeStartTime: '10:00',
          officeEndTime: '19:00',
          workingDays: [1, 2, 3, 4, 5],
          timezone: 'Asia/Kolkata',
        }),
      });
      assert.equal(okSetRes.status, 200);
      const setBody = await okSetRes.json();
      assert.equal(setBody.data.settings.gracePeriodMinutes, 15);
      assert.equal(setBody.data.settings.scheduledDurationMinutes, 540);

      // Existing earlier record for empDirect must keep its historical snapshot (09:30 - 18:30)
      const todayStr = getLocalDateString(new Date(), 'Asia/Kolkata');
      const existingDirect = await Attendance.findOne({
        employeeId: empDirect.userId,
        attendanceDate: todayStr,
      }).lean();
      assert.equal(existingDirect?.scheduleSnapshot.officeStartTime, '09:30');
    });

    await testCase('Auto-absent excludes weekly off days, company holidays, incomplete check-ins, inactive users, and is idempotent under concurrency', async () => {
      // Configure Monday-Friday working days, 10:00-19:00
      await AttendanceSettings.updateOne(
        { key: 'DEFAULT' },
        { $set: { workingDays: [1, 2, 3, 4, 5], officeStartTime: '10:00', officeEndTime: '19:00' } }
      );

      // Before closing time on today: if time is simulated before 19:00 IST -> skipped BEFORE_OFFICE_CLOSING_TIME
      const todayStr = getLocalDateString(new Date(), 'Asia/Kolkata');
      const beforeCloseRes = await runAutoAbsentMarking({
        targetDate: todayStr,
        now: localDateTimeToUtcDate(todayStr, 'Asia/Kolkata', '12:00'),
        enforceClosingTimeForToday: true,
      });
      assert.equal(beforeCloseRes.skippedReason, 'BEFORE_OFFICE_CLOSING_TIME');
      assert.equal(beforeCloseRes.markedCount, 0);

      // Pick a known past Sunday (weekly off): 2025-11-02 is Sunday
      const offRun = await runAutoAbsentMarking({ targetDate: '2025-11-02' });
      assert.equal(offRun.skippedReason, 'WEEKLY_OFF_DAY');
      assert.equal(offRun.markedCount, 0);

      // Pick a past Monday (working day): 2025-11-03; register a CompanyHoliday on 2025-11-03 first
      const holRes = await fetch(`${BASE_URL}/attendance/holidays`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: '2025-11-03',
          name: 'P3 Test Holiday',
          description: 'Annual founder holiday',
        }),
      });
      assert.equal(holRes.status, 201);

      const holRun = await runAutoAbsentMarking({ targetDate: '2025-11-03' });
      assert.equal(holRun.skippedReason, 'COMPANY_HOLIDAY');
      assert.equal(holRun.markedCount, 0);

      // Past working day Tuesday 2025-11-04 (not holiday): seed an incomplete check-in for empDirect on 2025-11-04
      await Attendance.create({
        employeeId: empDirect.userId,
        attendanceDate: '2025-11-04',
        checkInTime: localDateTimeToUtcDate('2025-11-04', 'Asia/Kolkata', '10:05'),
        checkOutTime: null,
        workingDurationMinutes: 0,
        status: 'PRESENT',
        isLate: false,
        isHalfDay: false,
        isIncomplete: true,
        source: 'SELF_SERVICE',
        scheduleSnapshot: {
          timezone: 'Asia/Kolkata',
          officeStartTime: '10:00',
          officeEndTime: '19:00',
          gracePeriodMinutes: 15,
          scheduledDurationMinutes: 540,
        },
      });

      // Run two concurrent auto-absent marking jobs simultaneously for 2025-11-04
      const [jobA, jobB] = await Promise.all([
        runAutoAbsentMarking({ targetDate: '2025-11-04', actorId: adminUser._id }),
        runAutoAbsentMarking({ targetDate: '2025-11-04', actorId: hr.token ? new mongoose.Types.ObjectId(hr.userId) : null }),
      ]);
      // Total newly marked across both concurrent invocations equals number of active employees without a record (no duplicates!)
      assert.ok(jobA.markedCount + jobB.markedCount >= 1);

      // Re-run sequentially -> must mark 0 additional records (idempotent)
      const jobAgain = await runAutoAbsentMarking({ targetDate: '2025-11-04' });
      assert.equal(jobAgain.markedCount, 0);

      // Inactive employee must NOT have been marked ABSENT
      const inactiveRec = await Attendance.findOne({
        employeeId: empInactive.userId,
        attendanceDate: '2025-11-04',
      }).lean();
      assert.equal(inactiveRec, null, 'Inactive employee must not be auto-marked absent');

      // Incomplete check-in on empDirect must NOT have been overwritten with ABSENT
      const incompleteRec = await Attendance.findOne({
        employeeId: empDirect.userId,
        attendanceDate: '2025-11-04',
      }).lean();
      assert.equal(incompleteRec?.isIncomplete, true);
      assert.equal(incompleteRec?.status, 'PRESENT');

      // Active absent target without record WAS marked ABSENT once
      const absentRecs = await Attendance.find({
        employeeId: empAbsentTarget.userId,
        attendanceDate: '2025-11-04',
      }).lean();
      assert.equal(absentRecs.length, 1);
      assert.equal(absentRecs[0].status, 'ABSENT');
      assert.equal(absentRecs[0].source, 'AUTO_ABSENT');
    });

    // ------------------------------------------------------------------------
    // Suite 4: Correction Requests, Manager Restrictions & Manual Edits
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 4: Correction Requests Workflow & Manual Audit History ---');

    await testCase('Correction workflow: employee submits, duplicate pending blocked, invalid times blocked, Manager cannot approve, HR/Admin approves & rejects cleanly', async () => {
      // Invalid correction: checkOut < checkIn rejected
      const badOrderRes = await fetch(`${BASE_URL}/attendance/corrections`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empDirect.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attendanceDate: '2025-11-04',
          requestType: 'MISSED_CHECK_OUT',
          requestedCheckOutTime: '09:00', // earlier than 10:05 check-in on record
          reason: 'Invalid earlier checkout attempt',
        }),
      });
      assert.equal(badOrderRes.status, 400);
      assert.equal((await badOrderRes.json()).error?.code, 'INVALID_TIME_RANGE');

      // Valid correction request for incomplete record on 2025-11-04 (check-in was 10:05, request check-out at 18:45 = 520m >= 50%)
      const submitRes = await fetch(`${BASE_URL}/attendance/corrections`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empDirect.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attendanceDate: '2025-11-04',
          requestType: 'MISSED_CHECK_OUT',
          requestedCheckOutTime: '18:45',
          reason: 'Forgot to punch out after client demo',
        }),
      });
      assert.equal(submitRes.status, 201);
      const corrId = (await submitRes.json()).data.correctionRequest._id as string;

      // Duplicate PENDING request for same date rejected (409)
      const dupCorrRes = await fetch(`${BASE_URL}/attendance/corrections`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empDirect.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attendanceDate: '2025-11-04',
          requestType: 'MISSED_CHECK_OUT',
          requestedCheckOutTime: '18:30',
          reason: 'Duplicate request attempt',
        }),
      });
      assert.equal(dupCorrRes.status, 409);
      assert.equal((await dupCorrRes.json()).error?.code, 'PENDING_CORRECTION_EXISTS');

      // Manager cannot approve or reject correction requests (403)
      const mgrApproveRes = await fetch(`${BASE_URL}/attendance/corrections/${corrId}/review`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${mgr.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'APPROVED' }),
      });
      assert.equal(mgrApproveRes.status, 403);

      // HR approves correction -> updates Attendance on 2025-11-04 to PRESENT with 520 working mins
      const hrApproveRes = await fetch(`${BASE_URL}/attendance/corrections/${corrId}/review`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${hr.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision: 'APPROVED',
          reviewRemarks: 'Verified with team lead',
        }),
      });
      assert.equal(hrApproveRes.status, 200);
      const approveBody = await hrApproveRes.json();
      assert.equal(approveBody.data.correctionRequest.status, 'APPROVED');
      assert.equal(approveBody.data.attendanceRecord.isIncomplete, false);
      assert.equal(approveBody.data.attendanceRecord.workingDurationMinutes, 520);
      assert.equal(approveBody.data.attendanceRecord.status, 'PRESENT');

      // Re-reviewing already-approved request returns 409
      const reReviewRes = await fetch(`${BASE_URL}/attendance/corrections/${corrId}/review`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'REJECTED' }),
      });
      assert.equal(reReviewRes.status, 409);

      // Rejection test on empAbsentTarget's 2025-11-04 ABSENT record -> attendance stays ABSENT
      const req2Res = await fetch(`${BASE_URL}/attendance/corrections`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${empAbsentTarget.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          attendanceDate: '2025-11-04',
          requestType: 'MISSING_RECORD',
          requestedCheckInTime: '10:00',
          requestedCheckOutTime: '19:00',
          reason: 'Testing rejection leaves record untouched',
        }),
      });
      assert.equal(req2Res.status, 201);
      const corr2Id = (await req2Res.json()).data.correctionRequest._id as string;

      const rejRes = await fetch(`${BASE_URL}/attendance/corrections/${corr2Id}/review`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'REJECTED', reviewRemarks: 'Unverified claim' }),
      });
      assert.equal(rejRes.status, 200);
      assert.equal((await rejRes.json()).data.correctionRequest.status, 'REJECTED');

      const stillAbsent = await Attendance.findOne({
        employeeId: empAbsentTarget.userId,
        attendanceDate: '2025-11-04',
      }).lean();
      assert.equal(stillAbsent?.status, 'ABSENT');
    });

    await testCase('Direct Admin/HR manual attendance create & edit recalculates duration & creates HR audit log', async () => {
      // Test POST /attendance manual creation + CSV formula neutralization fixture
      const manualCreateRes = await fetch(`${BASE_URL}/attendance`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId: empConcurrent.userId,
          attendanceDate: '2025-11-05',
          checkInTime: '10:00',
          checkOutTime: '19:00',
          manualRemarks: '=cmd|check',
        }),
      });
      assert.equal(manualCreateRes.status, 201);
      const createdManualBody = await manualCreateRes.json();
      assert.equal(createdManualBody.data.record.workingDurationMinutes, 540);
      assert.equal(createdManualBody.data.record.status, 'PRESENT');

      const targetRec = await Attendance.findOne({
        employeeId: empAbsentTarget.userId,
        attendanceDate: '2025-11-04',
      }).lean();
      assert.ok(targetRec !== null);

      // Manual edit checkOut < checkIn rejected
      const badEdit = await fetch(`${BASE_URL}/attendance/${targetRec!._id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ checkInTime: '15:00', checkOutTime: '12:00' }),
      });
      assert.equal(badEdit.status, 400);

      // Valid manual correction: 10:30 (late) to 14:30 (240 mins < 270 half-day threshold on 540 schedule)
      const okEdit = await fetch(`${BASE_URL}/attendance/${targetRec!._id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          checkInTime: '10:30',
          checkOutTime: '14:30',
          manualRemarks: 'Worked partial shift with late arrival',
        }),
      });
      assert.equal(okEdit.status, 200);
      const editBody = await okEdit.json();
      assert.equal(editBody.data.record.workingDurationMinutes, 240);
      assert.equal(editBody.data.record.isLate, true);
      assert.equal(editBody.data.record.isHalfDay, true);
      assert.equal(editBody.data.record.status, 'HALF_DAY');
      assert.equal(editBody.data.record.isManuallyCorrected, true);

      const manualLogs = await HrAuditLog.find({
        targetUserId: empAbsentTarget.userId,
        action: 'ATTENDANCE_MANUAL_UPDATED',
      }).lean();
      assert.equal(manualLogs.length, 1);
    });

    // ------------------------------------------------------------------------
    // Suite 5: Authorization Scoping & Reports/CSV/Excel Exports
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 5: RBAC, Manager Direct-Report Isolation & CSV/XLSX Exports ---');

    await testCase('Manager team attendance includes direct reports ONLY and excludes project-only members; Employees & Managers blocked from Admin endpoints', async () => {
      // Seed attendance for empProjOnly (Project member under mgr, NOT direct report) on 2025-11-04
      await Attendance.updateOne(
        { employeeId: empProjOnly.userId, attendanceDate: '2025-11-04' },
        {
          $setOnInsert: {
            employeeId: empProjOnly.userId,
            attendanceDate: '2025-11-04',
            checkInTime: localDateTimeToUtcDate('2025-11-04', 'Asia/Kolkata', '10:00'),
            checkOutTime: localDateTimeToUtcDate('2025-11-04', 'Asia/Kolkata', '19:00'),
            workingDurationMinutes: 540,
            status: 'PRESENT',
            isLate: false,
            isHalfDay: false,
            isIncomplete: false,
            source: 'SELF_SERVICE',
            scheduleSnapshot: {
              timezone: 'Asia/Kolkata',
              officeStartTime: '10:00',
              officeEndTime: '19:00',
              gracePeriodMinutes: 15,
              scheduledDurationMinutes: 540,
            },
          },
        },
        { upsert: true }
      );

      const teamRes = await fetch(`${BASE_URL}/attendance/team?date=2025-11-04`, {
        headers: { Authorization: `Bearer ${mgr.token}` },
      });
      assert.equal(teamRes.status, 200);
      const teamIds = (await teamRes.json()).data.records.map((r: any) => r.employeeId);
      assert.ok(teamIds.includes(empDirect.userId), 'Direct report must be visible to Manager');
      assert.ok(
        teamIds.includes(empAbsentTarget.userId),
        'Direct report must be visible to Manager'
      );
      assert.ok(
        !teamIds.includes(empProjOnly.userId),
        'Project-only member (not reporting to Manager) MUST NOT appear in Manager team attendance'
      );

      // Manager querying ?employeeId=empProjOnly must be rejected (403)
      const mgrBolaRes = await fetch(
        `${BASE_URL}/attendance/team?employeeId=${empProjOnly.userId}`,
        { headers: { Authorization: `Bearer ${mgr.token}` } }
      );
      assert.equal(mgrBolaRes.status, 403);

      // Employee and Manager rejected from org attendance, reports, exports, settings write, and manual edit
      for (const blockedToken of [empDirect.token, mgr.token]) {
        const orgList = await fetch(`${BASE_URL}/attendance`, {
          headers: { Authorization: `Bearer ${blockedToken}` },
        });
        assert.equal(orgList.status, 403);

        const repRes = await fetch(`${BASE_URL}/attendance/reports`, {
          headers: { Authorization: `Bearer ${blockedToken}` },
        });
        assert.equal(repRes.status, 403);

        const expRes = await fetch(`${BASE_URL}/attendance/reports/export?format=csv`, {
          headers: { Authorization: `Bearer ${blockedToken}` },
        });
        assert.equal(expRes.status, 403);
      }

      // Employee sees only own history & corrections
      const empHistRes = await fetch(`${BASE_URL}/attendance/me`, {
        headers: { Authorization: `Bearer ${empDirect.token}` },
      });
      assert.equal(empHistRes.status, 200);
      const empHistRecords = (await empHistRes.json()).data.records;
      for (const rec of empHistRecords) {
        assert.equal(rec.employeeId, empDirect.userId);
      }

      // Spoofed employeeId/status/future date on correction submission rejected (400)
      const spoofCorrRes = await fetch(`${BASE_URL}/attendance/corrections`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empDirect.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId: empProjOnly.userId,
          attendanceDate: '2025-11-04',
          requestType: 'MISSING_RECORD',
          requestedCheckInTime: '10:00',
          reason: 'Trying to inject another user ID',
        }),
      });
      assert.equal(spoofCorrRes.status, 400);

      const futureCorrRes = await fetch(`${BASE_URL}/attendance/corrections`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${empDirect.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attendanceDate: '2099-01-01',
          requestType: 'MISSING_RECORD',
          requestedCheckInTime: '10:00',
          reason: 'Future date correction should fail',
        }),
      });
      assert.equal(futureCorrRes.status, 400);
      assert.equal((await futureCorrRes.json()).error?.code, 'FUTURE_DATE_NOT_ALLOWED');

      // HR self-approval strictly forbidden (403 SELF_APPROVAL_FORBIDDEN)
      const hrSelfCorrRes = await fetch(`${BASE_URL}/attendance/corrections`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attendanceDate: '2025-11-05',
          requestType: 'MISSING_RECORD',
          requestedCheckInTime: '10:00',
          requestedCheckOutTime: '19:00',
          reason: 'HR self correction test',
        }),
      });
      assert.equal(hrSelfCorrRes.status, 201);
      const hrSelfCorrId = (await hrSelfCorrRes.json()).data.correctionRequest._id as string;

      const hrSelfApprove = await fetch(
        `${BASE_URL}/attendance/corrections/${hrSelfCorrId}/review`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${hr.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision: 'APPROVED' }),
        }
      );
      assert.equal(hrSelfApprove.status, 403);
      assert.equal((await hrSelfApprove.json()).error?.code, 'SELF_APPROVAL_FORBIDDEN');
    });

    await testCase('Reports and CSV/XLSX exports generate valid, filtered, formula-safe downloads and handle empty datasets', async () => {
      // Filtered report for 2025-11-04
      const repRes = await fetch(
        `${BASE_URL}/attendance/reports?reportType=DAILY&date=2025-11-04&search=${encodeURIComponent(
          empDirect.employeeCode
        )}`,
        { headers: { Authorization: `Bearer ${hr.token}` } }
      );
      assert.equal(repRes.status, 200);
      const repBody = await repRes.json();
      assert.equal(repBody.data.records.length, 1);
      assert.equal(repBody.data.employeeBreakdown.length, 1);
      assert.equal(repBody.data.employeeBreakdown[0].employeeId, empDirect.userId);

      // CSV export respects filters & uses Asia/Kolkata local timestamps
      const csvRes = await fetch(
        `${BASE_URL}/attendance/reports/export?format=csv&date=2025-11-04&search=${encodeURIComponent(
          empDirect.employeeCode
        )}`,
        { headers: { Authorization: `Bearer ${hr.token}` } }
      );
      assert.equal(csvRes.status, 200);
      assert.ok(csvRes.headers.get('content-type')?.includes('text/csv'));
      const csvText = await csvRes.text();
      assert.ok(csvText.includes('2025-11-04'));
      assert.ok(csvText.includes(empDirect.employeeCode));
      assert.ok(!csvText.includes(empProjOnly.employeeCode), 'Export must strictly respect filters');

      // Excel (.xlsx) export returns valid ZIP OpenXML workbook with sheet XML inside
      const xlsxRes = await fetch(
        `${BASE_URL}/attendance/reports/export?format=xlsx&date=2025-11-04`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      assert.equal(xlsxRes.status, 200);
      assert.ok(
        xlsxRes.headers
          .get('content-type')
          ?.includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      );
      const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
      assert.equal(xlsxBuf.readUInt32LE(0), 0x04034b50, 'XLSX buffer must begin with PKZip signature');
      assert.ok(xlsxBuf.includes(Buffer.from('xl/worksheets/sheet1.xml')));

      // Empty report exports cleanly with valid CSV headers and valid XLSX container
      const formulaCsvRes = await fetch(
        `${BASE_URL}/attendance/reports/export?format=csv&date=2025-11-05`,
        { headers: { Authorization: `Bearer ${hr.token}` } }
      );
      assert.equal(formulaCsvRes.status, 200);
      const formulaCsvText = await formulaCsvRes.text();
      assert.ok(
        formulaCsvText.includes("'=cmd|check"),
        'CSV export must neutralize formula-injection payloads cleanly'
      );

      const emptyCsvRes = await fetch(
        `${BASE_URL}/attendance/reports/export?format=csv&date=2020-01-01`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      assert.equal(emptyCsvRes.status, 200);
      const emptyCsvText = await emptyCsvRes.text();
      assert.ok(emptyCsvText.includes('Attendance Date'));

      const emptyXlsxRes = await fetch(
        `${BASE_URL}/attendance/reports/export?format=xlsx&date=2020-01-01`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      assert.equal(emptyXlsxRes.status, 200);
      const emptyXlsxBuf = Buffer.from(await emptyXlsxRes.arrayBuffer());
      assert.equal(emptyXlsxBuf.readUInt32LE(0), 0x04034b50);

      // Silence unused import warning check on zlib if needed (used by export builder indirectly)
      assert.ok(typeof zlib.crc32 === 'function');
    });

    // ------------------------------------------------------------------------
    // Suite 6: Phase 3.1 — HR_MANAGER Self-Service & IDOR Isolation
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 6: Phase 3.1 HR_MANAGER Self-Service & Authorization Hardening ---');

    const extractXlsxSheetXml = (zipBuf: Buffer): string => {
      let offset = 0;
      while (offset + 30 <= zipBuf.length) {
        const sig = zipBuf.readUInt32LE(offset);
        if (sig !== 0x04034b50) break;
        const compressedSize = zipBuf.readUInt32LE(offset + 18);
        const nameLen = zipBuf.readUInt16LE(offset + 26);
        const extraLen = zipBuf.readUInt16LE(offset + 28);
        const nameStart = offset + 30;
        const entryName = zipBuf.subarray(nameStart, nameStart + nameLen).toString('utf8');
        const dataStart = nameStart + nameLen + extraLen;
        const dataEnd = dataStart + compressedSize;
        if (entryName === 'xl/worksheets/sheet1.xml') {
          return zlib.inflateRawSync(zipBuf.subarray(dataStart, dataEnd)).toString('utf8');
        }
        offset = dataEnd;
      }
      throw new Error('sheet1.xml not found inside XLSX archive');
    };

    await testCase('HR_MANAGER self-service check-in, check-out, personal history, summary, and auto-absent inclusion work accurately', async () => {
      // Confirm prior auto-absent run on 2025-11-04 included eligible HR_MANAGER account
      const hrAutoAbsent = await Attendance.findOne({
        employeeId: hr.userId,
        attendanceDate: '2025-11-04',
      }).lean();
      assert.ok(hrAutoAbsent !== null, 'Eligible HR_MANAGER must be included in auto-absent');
      assert.equal(hrAutoAbsent?.status, 'ABSENT');
      assert.equal(hrAutoAbsent?.source, 'AUTO_ABSENT');

      // HR_MANAGER can view today self-service status
      const todayRes = await fetch(`${BASE_URL}/attendance/me/today`, {
        headers: { Authorization: `Bearer ${hr.token}` },
      });
      assert.equal(todayRes.status, 200);
      const todayBody = await todayRes.json();
      assert.equal(todayBody.data.record, null);

      // HR_MANAGER can check in via self-service
      const hrCheckInRes = await fetch(`${BASE_URL}/attendance/check-in`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(hrCheckInRes.status, 201);
      const hrCheckInBody = await hrCheckInRes.json();
      assert.equal(hrCheckInBody.data.record.employeeId, hr.userId);
      assert.equal(hrCheckInBody.data.record.isIncomplete, true);

      // Shift HR checkInTime back 3 hours in DB so check-out computes ~180m deterministically
      await Attendance.updateOne(
        { _id: hrCheckInBody.data.record._id },
        { $set: { checkInTime: new Date(Date.now() - 3 * 60 * 60 * 1000) } }
      );

      // HR_MANAGER can check out via self-service
      const hrCheckOutRes = await fetch(`${BASE_URL}/attendance/check-out`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(hrCheckOutRes.status, 200);
      const hrCheckOutBody = await hrCheckOutRes.json();
      assert.equal(hrCheckOutBody.data.record.isIncomplete, false);
      assert.ok(hrCheckOutBody.data.record.workingDurationMinutes >= 179);

      // HR_MANAGER can inspect personal history & summary (including 2025-11 absent entry & current month hours)
      const novHistRes = await fetch(`${BASE_URL}/attendance/me?month=2025-11`, {
        headers: { Authorization: `Bearer ${hr.token}` },
      });
      assert.equal(novHistRes.status, 200);
      const novHistBody = await novHistRes.json();
      assert.ok(novHistBody.data.summary.absentCount >= 1);
      for (const rec of novHistBody.data.records) {
        assert.equal(rec.employeeId, hr.userId);
      }

      const currMonthStr = getDefaultExportMonth();
      const currHistRes = await fetch(`${BASE_URL}/attendance/me?month=${currMonthStr}`, {
        headers: { Authorization: `Bearer ${hr.token}` },
      });
      assert.equal(currHistRes.status, 200);
      const currHistBody = await currHistRes.json();
      assert.ok(currHistBody.data.summary.totalWorkingMinutes >= 179);
      assert.ok(currHistBody.data.records.length >= 1);
      for (const rec of currHistBody.data.records) {
        assert.equal(rec.employeeId, hr.userId);
      }

      // HR_MANAGER can view their own submitted correction request list
      const myCorrRes = await fetch(`${BASE_URL}/attendance/corrections/me`, {
        headers: { Authorization: `Bearer ${hr.token}` },
      });
      assert.equal(myCorrRes.status, 200);
      const myCorrBody = await myCorrRes.json();
      assert.ok(myCorrBody.data.correctionRequests.length >= 1);
      for (const reqItem of myCorrBody.data.correctionRequests) {
        assert.equal(reqItem.employeeId, hr.userId);
      }
    });

    await testCase('HR_MANAGER cannot abuse self-service IDs for IDOR or self-reject/approve correction requests', async () => {
      // Parameter-tampering / IDOR on self-service endpoints must reject cross-user employeeId
      for (const url of [
        `${BASE_URL}/attendance/me/today?employeeId=${empDirect.userId}`,
        `${BASE_URL}/attendance/me?employeeId=${empDirect.userId}`,
        `${BASE_URL}/attendance/corrections/me?employeeId=${empDirect.userId}`,
      ]) {
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${hr.token}` },
        });
        assert.equal(res.status, 403, `Expected 403 on ${url}`);
      }

      // Spoofing employeeId in check-in / correction body rejected
      const bodySpoofIn = await fetch(`${BASE_URL}/attendance/check-in`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeId: empDirect.userId }),
      });
      assert.equal(bodySpoofIn.status, 400);

      // Submit a new correction request for HR on 2025-11-04 and verify self-reject & self-approve both blocked
      const hrNewCorrRes = await fetch(`${BASE_URL}/attendance/corrections`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hr.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attendanceDate: '2025-11-04',
          requestType: 'MISSING_RECORD',
          requestedCheckInTime: '10:00',
          requestedCheckOutTime: '19:00',
          reason: 'Verify HR self-review prevention',
        }),
      });
      assert.equal(hrNewCorrRes.status, 201);
      const hrNewCorrId = (await hrNewCorrRes.json()).data.correctionRequest._id as string;

      const hrSelfReject = await fetch(
        `${BASE_URL}/attendance/corrections/${hrNewCorrId}/review`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${hr.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision: 'REJECTED', reviewRemarks: 'Self-reject attempt' }),
        }
      );
      assert.equal(hrSelfReject.status, 403);
      assert.equal((await hrSelfReject.json()).error?.code, 'SELF_APPROVAL_FORBIDDEN');

      // Peer Admin CAN review and approve HR_MANAGER's correction request
      const adminApproveHr = await fetch(
        `${BASE_URL}/attendance/corrections/${hrNewCorrId}/review`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision: 'APPROVED', reviewRemarks: 'Verified by Admin' }),
        }
      );
      assert.equal(adminApproveHr.status, 200);
      assert.equal((await adminApproveHr.json()).data.correctionRequest.status, 'APPROVED');

      // HR_MANAGER still cannot view manager team attendance endpoint or gain project/employee privileges
      const hrTeamAttRes = await fetch(`${BASE_URL}/attendance/team`, {
        headers: { Authorization: `Bearer ${hr.token}` },
      });
      assert.equal(hrTeamAttRes.status, 403);
    });

    // ------------------------------------------------------------------------
    // Suite 7: Phase 3.1 — Safe Default Attendance Export Period & Validation
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 7: Phase 3.1 Safe Default Export Period & Filter Validation ---');

    await testCase('Export defaults to current Asia/Kolkata calendar month for both CSV and XLSX', async () => {
      // Verify UTC midnight boundary in Asia/Kolkata calendar month helper
      assert.equal(getDefaultExportMonth(new Date('2026-11-30T19:00:00.000Z')), '2026-12');
      assert.equal(getDefaultExportMonth(new Date('2026-11-30T18:00:00.000Z')), '2026-11');

      // Seed a historical October 2025 sentinel record that must NEVER appear in default (unfiltered) exports
      await Attendance.updateOne(
        { employeeId: empDirect.userId, attendanceDate: '2025-10-15' },
        {
          $setOnInsert: {
            employeeId: empDirect.userId,
            attendanceDate: '2025-10-15',
            checkInTime: localDateTimeToUtcDate('2025-10-15', 'Asia/Kolkata', '10:00'),
            checkOutTime: localDateTimeToUtcDate('2025-10-15', 'Asia/Kolkata', '19:00'),
            workingDurationMinutes: 540,
            status: 'PRESENT',
            isLate: false,
            isHalfDay: false,
            isIncomplete: false,
            source: 'HR_MANUAL',
            manualRemarks: 'OLD_OCTOBER_SENTINEL',
            scheduleSnapshot: {
              timezone: 'Asia/Kolkata',
              officeStartTime: '10:00',
              officeEndTime: '19:00',
              gracePeriodMinutes: 15,
              scheduledDurationMinutes: 540,
            },
          },
        },
        { upsert: true }
      );

      const currentKolkataMonth = getDefaultExportMonth();

      // CSV export without filters defaults strictly to current Asia/Kolkata calendar month
      const defaultCsvRes = await fetch(`${BASE_URL}/attendance/reports/export?format=csv`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(defaultCsvRes.status, 200);
      const defaultCsvText = await defaultCsvRes.text();
      assert.ok(
        defaultCsvText.includes(currentKolkataMonth),
        'Default CSV export must include current Asia/Kolkata month records'
      );
      assert.ok(
        !defaultCsvText.includes('2025-10-15') && !defaultCsvText.includes('OLD_OCTOBER_SENTINEL'),
        'Default CSV export must exclude records outside current Asia/Kolkata month'
      );
      assert.ok(!defaultCsvText.includes('2025-11-04'));

      // Non-date filter alone (?status=PRESENT) also stays bounded to current Asia/Kolkata month
      const statusOnlyCsvRes = await fetch(
        `${BASE_URL}/attendance/reports/export?format=csv&status=PRESENT`,
        { headers: { Authorization: `Bearer ${hr.token}` } }
      );
      assert.equal(statusOnlyCsvRes.status, 200);
      const statusOnlyCsvText = await statusOnlyCsvRes.text();
      assert.ok(!statusOnlyCsvText.includes('OLD_OCTOBER_SENTINEL'));

      // XLSX export without filters applies the exact same default Asia/Kolkata month
      const defaultXlsxRes = await fetch(`${BASE_URL}/attendance/reports/export?format=xlsx`, {
        headers: { Authorization: `Bearer ${hr.token}` },
      });
      assert.equal(defaultXlsxRes.status, 200);
      const defaultXlsxBuf = Buffer.from(await defaultXlsxRes.arrayBuffer());
      assert.equal(defaultXlsxBuf.readUInt32LE(0), 0x04034b50);
      const defaultSheetXml = extractXlsxSheetXml(defaultXlsxBuf);
      assert.ok(defaultSheetXml.includes(currentKolkataMonth));
      assert.ok(
        !defaultSheetXml.includes('OLD_OCTOBER_SENTINEL') &&
          !defaultSheetXml.includes('2025-11-04'),
        'Default XLSX export must exclude out-of-month records'
      );
    });

    await testCase('Explicit month & date-range filters work; formula injection stays neutralized; invalid/contradictory combinations & unauthorized roles rejected', async () => {
      // Explicit month export works (2025-11) for both CSV & XLSX
      const novCsvRes = await fetch(`${BASE_URL}/attendance/reports/export?format=csv&month=2025-11`, {
        headers: { Authorization: `Bearer ${hr.token}` },
      });
      assert.equal(novCsvRes.status, 200);
      const novCsvText = await novCsvRes.text();
      assert.ok(novCsvText.includes('2025-11-04'));
      assert.ok(novCsvText.includes('2025-11-05'));
      assert.ok(!novCsvText.includes('OLD_OCTOBER_SENTINEL'));
      assert.ok(novCsvText.includes("'=cmd|check"));

      // Formula injection neutralization verified inside XLSX sheet XML as well
      const novXlsxRes = await fetch(
        `${BASE_URL}/attendance/reports/export?format=xlsx&date=2025-11-05`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      assert.equal(novXlsxRes.status, 200);
      const novSheetXml = extractXlsxSheetXml(Buffer.from(await novXlsxRes.arrayBuffer()));
      assert.ok(
        novSheetXml.includes('&apos;=cmd|check') || novSheetXml.includes("'=cmd|check"),
        'XLSX must neutralize formula triggers cleanly'
      );

      // Explicit date-range filter (2025-10-01 to 2025-10-31) captures sentinel cleanly
      const rangeCsvRes = await fetch(
        `${BASE_URL}/attendance/reports/export?format=csv&startDate=2025-10-01&endDate=2025-10-31`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      assert.equal(rangeCsvRes.status, 200);
      const rangeCsvText = await rangeCsvRes.text();
      assert.ok(rangeCsvText.includes('OLD_OCTOBER_SENTINEL'));
      assert.ok(!rangeCsvText.includes('2025-11-04'));

      // Invalid dates & contradictory combinations rejected with 400 VALIDATION_ERROR
      const badExportQueries = [
        'format=csv&date=2026-02-30',
        'format=csv&month=2026-13',
        'format=csv&startDate=bad-date',
        'format=csv&startDate=2025-11-10&endDate=2025-11-01',
        'format=csv&date=2025-11-04&month=2025-11',
        'format=xlsx&date=2025-11-04&startDate=2025-11-01&endDate=2025-11-05',
        'format=csv&month=2025-11&endDate=2025-11-30',
      ];
      for (const qs of badExportQueries) {
        const res = await fetch(`${BASE_URL}/attendance/reports/export?${qs}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        assert.equal(res.status, 400, `Expected 400 VALIDATION_ERROR for ?${qs}`);
      }

      // Contradictory range check on /attendance/me and /attendance/reports too
      const badRangeMe = await fetch(
        `${BASE_URL}/attendance/me?startDate=2025-11-10&endDate=2025-11-01`,
        { headers: { Authorization: `Bearer ${hr.token}` } }
      );
      assert.equal(badRangeMe.status, 400);

      // Unauthenticated -> 401; Employee & Manager denied -> 403 on export (CSV & XLSX), while Manager /team remains direct-reports-only
      const unauthExp = await fetch(`${BASE_URL}/attendance/reports/export?format=csv`);
      assert.equal(unauthExp.status, 401);

      for (const deniedToken of [empDirect.token, mgr.token]) {
        for (const fmt of ['csv', 'xlsx']) {
          const deniedRes = await fetch(
            `${BASE_URL}/attendance/reports/export?format=${fmt}&month=2025-11`,
            { headers: { Authorization: `Bearer ${deniedToken}` } }
          );
          assert.equal(deniedRes.status, 403, `Expected 403 for denied ${fmt} export`);
        }
      }

      const mgrTeamVerify = await fetch(`${BASE_URL}/attendance/team?month=2025-11`, {
        headers: { Authorization: `Bearer ${mgr.token}` },
      });
      assert.equal(mgrTeamVerify.status, 200);
      const mgrTeamIds = (await mgrTeamVerify.json()).data.records.map((r: any) => r.employeeId);
      assert.ok(mgrTeamIds.includes(empDirect.userId));
      assert.ok(!mgrTeamIds.includes(empProjOnly.userId));
      assert.ok(!mgrTeamIds.includes(hr.userId));
    });

    console.log('\n================================================================');
    console.log(`Phase 3 Attendance Test Summary: ${passed} Passed, ${failed} Failed`);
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
  console.error('❌ Phase 3 attendance test suite crashed:', err);
  process.exit(1);
});
