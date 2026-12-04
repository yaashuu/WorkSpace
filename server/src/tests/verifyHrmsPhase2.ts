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
import { HrAuditLog } from '../models/HrAuditLog';
import { Project } from '../models/Project';
import { ProjectMembership } from '../models/ProjectMembership';
import { Conversation } from '../models/Conversation';
import { ActivityLog } from '../models/ActivityLog';
import { hashPassword } from '../utils/password';
import { signToken } from '../utils/jwt';

const TEST_PORT = 5082;
const BASE_URL = `http://localhost:${TEST_PORT}/api/v1`;
const TEST_DOMAIN = 'hrms-p2-test.com';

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
  const projects = await Project.find({ key: /^P2HR/ }).select('_id');
  const projectIds = projects.map((p) => p._id);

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
  console.log('WorkSpace Phase 2 — Employee Management & Directory Tests');
  console.log('================================================================\n');

  await connectTestDatabase();
  assertTestDatabaseConnection();
  await cleanup();

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(TEST_PORT, () => resolve()));
  console.log(`Test HTTP server listening on ${BASE_URL}\n`);

  try {
    const pwdHash = await hashPassword('Phase2Pass123!');

    const adminUser = await User.create({
      email: `admin@${TEST_DOMAIN}`,
      fullName: 'Phase2 Admin',
      passwordHash: pwdHash,
      globalRole: 'ADMIN',
      isActive: true,
      mustChangePassword: false,
    });
    await EmployeeProfile.create({
      userId: adminUser._id,
      employeeCode: 'EMP-9101',
      joiningDate: new Date('2023-01-10'),
      employmentStatus: 'ACTIVE',
      employmentType: 'FULL_TIME',
    });
    const adminToken = signToken({
      userId: adminUser._id.toString(),
      email: adminUser.email,
      globalRole: 'ADMIN',
    });

    const createEmp = async (payload: {
      fullName: string;
      email: string;
      globalRole: 'HR_MANAGER' | 'MANAGER' | 'EMPLOYEE';
      reportingManagerId?: string | null;
      joiningDate?: string;
      employmentType?: 'FULL_TIME' | 'PART_TIME' | 'CONTRACT' | 'INTERN';
    }) => {
      const res = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ...payload,
          temporaryPassword: 'TempPass123!',
        }),
      });
      assert.equal(res.status, 201, `Failed creating ${payload.email}: status ${res.status}`);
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

    const hr = await createEmp({
      fullName: 'Hannah HR',
      email: `hr@${TEST_DOMAIN}`,
      globalRole: 'HR_MANAGER',
      joiningDate: '2024-01-15',
      employmentType: 'FULL_TIME',
    });
    const mgrAlpha = await createEmp({
      fullName: 'Alice Manager',
      email: `mgr-alpha@${TEST_DOMAIN}`,
      globalRole: 'MANAGER',
      joiningDate: '2024-02-01',
      employmentType: 'FULL_TIME',
    });
    const mgrBeta = await createEmp({
      fullName: 'Bob Manager',
      email: `mgr-beta@${TEST_DOMAIN}`,
      globalRole: 'MANAGER',
      joiningDate: '2024-02-10',
      employmentType: 'FULL_TIME',
    });
    const empDirectOnly = await createEmp({
      fullName: 'Charlie Direct',
      email: `charlie@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: mgrAlpha.userId,
      joiningDate: '2024-05-01',
      employmentType: 'PART_TIME',
    });
    const empProjectOnly = await createEmp({
      fullName: 'Diana Project',
      email: `diana@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: null,
      joiningDate: '2024-06-01',
      employmentType: 'CONTRACT',
    });
    const empBoth = await createEmp({
      fullName: 'Evan Overlap',
      email: `evan@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: mgrAlpha.userId,
      joiningDate: '2024-04-01',
      employmentType: 'FULL_TIME',
    });
    const empInactiveDirect = await createEmp({
      fullName: 'Frank InactiveDirect',
      email: `frank-inact@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: mgrAlpha.userId,
      joiningDate: '2024-03-01',
      employmentType: 'INTERN',
    });
    const empUnrelated = await createEmp({
      fullName: 'Grace Unrelated',
      email: `grace@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
      reportingManagerId: mgrBeta.userId,
      joiningDate: '2024-07-01',
      employmentType: 'FULL_TIME',
    });

    // Deactivate Frank while keeping his reporting relationship intact
    const deactFrank = await fetch(`${BASE_URL}/employees/${empInactiveDirect.userId}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: false }),
    });
    assert.equal(deactFrank.status, 200);

    // Project Alpha (PRIVATE, Primary PM = mgrAlpha; members = empProjectOnly, empBoth)
    const projAlphaRes = await fetch(`${BASE_URL}/projects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Phase2 Project Alpha',
        key: 'P2HRALPHA',
        primaryManagerId: mgrAlpha.userId,
      }),
    });
    assert.equal(projAlphaRes.status, 201);
    const projAlphaId = (await projAlphaRes.json()).data.project._id as string;

    // Project Beta (PRIVATE, Primary PM = mgrBeta; members = empDirectOnly, empUnrelated, and mgrAlpha as ORDINARY MEMBER!)
    const projBetaRes = await fetch(`${BASE_URL}/projects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Phase2 Secret Beta',
        key: 'P2HRBETA',
        primaryManagerId: mgrBeta.userId,
      }),
    });
    assert.equal(projBetaRes.status, 201);
    const projBetaId = (await projBetaRes.json()).data.project._id as string;

    // Project Gamma (PUBLIC, Primary PM = mgrBeta; member = empDirectOnly)
    const projGammaRes = await fetch(`${BASE_URL}/projects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Phase2 Public Gamma',
        key: 'P2HRGAMMA',
        primaryManagerId: mgrBeta.userId,
      }),
    });
    assert.equal(projGammaRes.status, 201);
    const projGammaId = (await projGammaRes.json()).data.project._id as string;
    await fetch(`${BASE_URL}/projects/${projGammaId}/visibility`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ visibility: 'PUBLIC' }),
    });

    // Seed ProjectMemberships directly to test all membership combinations cleanly
    await ProjectMembership.insertMany([
      {
        projectId: projAlphaId,
        userId: empProjectOnly.userId,
        role: 'MEMBER',
        status: 'ACTIVE',
      },
      {
        projectId: projAlphaId,
        userId: empBoth.userId,
        role: 'MEMBER',
        status: 'ACTIVE',
      },
      {
        projectId: projBetaId,
        userId: empDirectOnly.userId,
        role: 'MEMBER',
        status: 'ACTIVE',
      },
      {
        projectId: projBetaId,
        userId: empUnrelated.userId,
        role: 'MEMBER',
        status: 'ACTIVE',
      },
      {
        projectId: projBetaId,
        userId: mgrAlpha.userId,
        role: 'MEMBER',
        status: 'ACTIVE',
      },
      {
        projectId: projGammaId,
        userId: empDirectOnly.userId,
        role: 'MEMBER',
        status: 'ACTIVE',
      },
    ]);

    // ------------------------------------------------------------------------
    // Suite 1: Employee Directory Role Access, Scoping, Search, Filter, Sort & Pagination
    // ------------------------------------------------------------------------
    console.log('--- Suite 1: Employee Directory & Access Controls ---');

    await testCase('ADMIN and HR_MANAGER can view all employees including inactive accounts', async () => {
      for (const token of [adminToken, hr.token]) {
        const res = await fetch(`${BASE_URL}/employees?search=${encodeURIComponent(TEST_DOMAIN)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(res.status, 200);
        const body = await res.json();
        const ids = body.data.employees.map((e: any) => e.user._id);
        for (const expectedId of [
          adminUser._id.toString(),
          hr.userId,
          mgrAlpha.userId,
          mgrBeta.userId,
          empDirectOnly.userId,
          empProjectOnly.userId,
          empBoth.userId,
          empInactiveDirect.userId,
          empUnrelated.userId,
        ]) {
          assert.ok(ids.includes(expectedId), `Expected employee ${expectedId} in directory`);
        }
        const frank = body.data.employees.find(
          (e: any) => e.user._id === empInactiveDirect.userId
        );
        assert.equal(frank.user.isActive, false);
        assert.equal(frank.employeeProfile.employmentStatus, 'INACTIVE');
      }
    });

    await testCase('Directory supports employmentType filter, search by code, sorting & pagination', async () => {
      // Search by employeeCode
      const codeRes = await fetch(
        `${BASE_URL}/employees?search=${encodeURIComponent(empProjectOnly.employeeCode)}`,
        { headers: { Authorization: `Bearer ${hr.token}` } }
      );
      assert.equal(codeRes.status, 200);
      const codeBody = await codeRes.json();
      assert.equal(codeBody.data.employees.length, 1);
      assert.equal(codeBody.data.employees[0].user._id, empProjectOnly.userId);

      // Filter by employmentType=CONTRACT & status=ACTIVE
      const contractRes = await fetch(
        `${BASE_URL}/employees?employmentType=CONTRACT&search=${encodeURIComponent(TEST_DOMAIN)}`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      assert.equal(contractRes.status, 200);
      const contractIds = (await contractRes.json()).data.employees.map((e: any) => e.user._id);
      assert.deepEqual(contractIds, [empProjectOnly.userId]);

      // Sorting by fullName asc & Pagination
      const page1Res = await fetch(
        `${BASE_URL}/employees?search=${encodeURIComponent(TEST_DOMAIN)}&sortBy=fullName&sortOrder=asc&page=1&limit=3`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      assert.equal(page1Res.status, 200);
      const page1Body = await page1Res.json();
      assert.equal(page1Body.data.employees.length, 3);
      assert.ok(page1Body.data.pagination.total >= 9);
      assert.ok(page1Body.data.pagination.totalPages >= 3);
      const names = page1Body.data.employees.map((e: any) => e.user.fullName);
      assert.deepEqual(
        names,
        [...names].sort((a, b) => a.localeCompare(b))
      );

      // Sorting by joiningDate asc
      const joinRes = await fetch(
        `${BASE_URL}/employees?search=${encodeURIComponent(TEST_DOMAIN)}&sortBy=joiningDate&sortOrder=asc`,
        { headers: { Authorization: `Bearer ${hr.token}` } }
      );
      assert.equal(joinRes.status, 200);
      const joinDates = (await joinRes.json()).data.employees
        .map((e: any) => e.employeeProfile?.joiningDate)
        .filter(Boolean)
        .map((d: string) => new Date(d).getTime());
      for (let i = 1; i < joinDates.length; i++) {
        assert.ok(joinDates[i] >= joinDates[i - 1], 'Expected ascending joiningDate order');
      }
    });

    await testCase('MANAGER directory includes direct reports, managed project members, inactive reports, no duplicates, and excludes unrelated employees', async () => {
      const res = await fetch(`${BASE_URL}/employees`, {
        headers: { Authorization: `Bearer ${mgrAlpha.token}` },
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      const list = body.data.employees as any[];
      const ids = list.map((e) => e.user._id);

      // Must contain unique entries only
      assert.equal(new Set(ids).size, ids.length, 'Overlapping employees must never be duplicated');

      // Direct report, project member, overlapping member, and inactive direct report are visible
      assert.ok(ids.includes(empDirectOnly.userId), 'Direct report must be visible');
      assert.ok(ids.includes(empProjectOnly.userId), 'Managed project member must be visible');
      assert.ok(ids.includes(empBoth.userId), 'Overlapping employee must be visible once');
      assert.ok(
        ids.includes(empInactiveDirect.userId),
        'Inactive direct report must remain visible'
      );

      // Must NOT include mgrBeta's direct report / Project Beta member even though mgrAlpha is an ordinary MEMBER of Project Beta!
      assert.ok(
        !ids.includes(empUnrelated.userId),
        'Being ordinary member on Project Beta must NOT expose unrelated Project Beta employees'
      );
      assert.ok(!ids.includes(adminUser._id.toString()), 'Admin must not appear in Manager scope');
      assert.ok(!ids.includes(hr.userId), 'HR must not appear in Manager scope');

      // Check relationshipContext on overlapping employee
      const evan = list.find((e) => e.user._id === empBoth.userId);
      assert.equal(evan.relationshipContext.isDirectReport, true);
      assert.equal(evan.relationshipContext.isProjectMember, true);
      assert.equal(evan.relationshipContext.managedProjects.length, 1);
      assert.equal(evan.relationshipContext.managedProjects[0].key, 'P2HRALPHA');
    });

    await testCase('EMPLOYEE cannot access global directory or Manager my-team endpoint (403)', async () => {
      const dirRes = await fetch(`${BASE_URL}/employees`, {
        headers: { Authorization: `Bearer ${empDirectOnly.token}` },
      });
      assert.equal(dirRes.status, 403);

      const teamRes = await fetch(`${BASE_URL}/employees/my-team`, {
        headers: { Authorization: `Bearer ${empDirectOnly.token}` },
      });
      assert.equal(teamRes.status, 403);
    });

    // ------------------------------------------------------------------------
    // Suite 2: Manager Team Overview Endpoint (/employees/my-team)
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 2: Manager Team View & Relationship Filtering ---');

    await testCase('my-team combines direct reports & managed project members cleanly without duplicates', async () => {
      const allRes = await fetch(`${BASE_URL}/employees/my-team`, {
        headers: { Authorization: `Bearer ${mgrAlpha.token}` },
      });
      assert.equal(allRes.status, 200);
      const allBody = await allRes.json();
      assert.equal(allBody.data.summary.totalUnique, 4);
      assert.equal(allBody.data.summary.directReportsCount, 3); // Charlie, Evan, Frank
      assert.equal(allBody.data.summary.projectMembersCount, 2); // Diana, Evan
      assert.equal(allBody.data.summary.bothCount, 1); // Evan

      // Filter by PROJECT_MEMBER only -> Diana and Evan, NOT Charlie (unless both)
      const pmOnlyRes = await fetch(`${BASE_URL}/employees/my-team?relationship=PROJECT_MEMBER`, {
        headers: { Authorization: `Bearer ${mgrAlpha.token}` },
      });
      assert.equal(pmOnlyRes.status, 200);
      const pmIds = (await pmOnlyRes.json()).data.team.map((t: any) => t.user._id);
      assert.ok(pmIds.includes(empProjectOnly.userId));
      assert.ok(pmIds.includes(empBoth.userId));
      assert.ok(!pmIds.includes(empDirectOnly.userId));

      // Filter by BOTH
      const bothRes = await fetch(`${BASE_URL}/employees/my-team?relationship=BOTH`, {
        headers: { Authorization: `Bearer ${mgrAlpha.token}` },
      });
      assert.equal(bothRes.status, 200);
      const bothIds = (await bothRes.json()).data.team.map((t: any) => t.user._id);
      assert.deepEqual(bothIds, [empBoth.userId]);
    });

    // ------------------------------------------------------------------------
    // Suite 3: Employee Details Authorization & Scoped Project Memberships
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 3: Employee Details Authorization & Data Isolation ---');

    await testCase('Manager can view authorized direct report & project member details without leaking unrelated private projects', async () => {
      // mgrAlpha views direct report Charlie (Charlie belongs to Project Beta PRIVATE managed by mgrBeta, and Project Gamma PUBLIC)
      const charlieRes = await fetch(`${BASE_URL}/employees/${empDirectOnly.userId}`, {
        headers: { Authorization: `Bearer ${mgrAlpha.token}` },
      });
      assert.equal(charlieRes.status, 200);
      const charlieBody = await charlieRes.json();
      assert.equal(charlieBody.data.relationshipContext.isDirectReport, true);
      assert.equal(charlieBody.data.relationshipContext.isProjectMember, false);

      // Charlie's Project Beta membership IS visible ONLY because mgrAlpha IS an explicit member of Project Beta;
      // Verify if an employee belongs to a private project that mgrAlpha is NOT a member or PM of, it is hidden:
      const dianaRes = await fetch(`${BASE_URL}/employees/${empProjectOnly.userId}`, {
        headers: { Authorization: `Bearer ${mgrAlpha.token}` },
      });
      assert.equal(dianaRes.status, 200);
      const dianaBody = await dianaRes.json();
      assert.equal(dianaBody.data.relationshipContext.isProjectMember, true);
      assert.equal(dianaBody.data.projectMemberships.length, 1);
      assert.equal(dianaBody.data.projectMemberships[0].key, 'P2HRALPHA');

      // Add empProjectOnly to a private Project Delta managed ONLY by mgrBeta (mgrAlpha has NO membership in Delta)
      const projDeltaRes = await fetch(`${BASE_URL}/projects`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Phase2 Isolated Delta',
          key: 'P2HRDELTA',
          primaryManagerId: mgrBeta.userId,
        }),
      });
      assert.equal(projDeltaRes.status, 201);
      const projDeltaId = (await projDeltaRes.json()).data.project._id as string;
      await ProjectMembership.create({
        projectId: projDeltaId,
        userId: empProjectOnly.userId,
        role: 'MEMBER',
        status: 'ACTIVE',
      });

      const dianaAfterRes = await fetch(`${BASE_URL}/employees/${empProjectOnly.userId}`, {
        headers: { Authorization: `Bearer ${mgrAlpha.token}` },
      });
      assert.equal(dianaAfterRes.status, 200);
      const dianaKeys = (await dianaAfterRes.json()).data.projectMemberships.map(
        (m: any) => m.key
      );
      assert.ok(dianaKeys.includes('P2HRALPHA'));
      assert.ok(
        !dianaKeys.includes('P2HRDELTA'),
        'Manager must NOT see unrelated private project membership P2HRDELTA'
      );

      // HR_MANAGER viewing empProjectOnly must NOT see private projects P2HRALPHA or P2HRDELTA, only PUBLIC projects
      const hrViewCharlie = await fetch(`${BASE_URL}/employees/${empDirectOnly.userId}`, {
        headers: { Authorization: `Bearer ${hr.token}` },
      });
      assert.equal(hrViewCharlie.status, 200);
      const hrCharlieKeys = (await hrViewCharlie.json()).data.projectMemberships.map(
        (m: any) => m.key
      );
      assert.ok(hrCharlieKeys.includes('P2HRGAMMA'), 'Public project visible');
      assert.ok(
        !hrCharlieKeys.includes('P2HRBETA'),
        'HR_MANAGER must NOT see private project P2HRBETA'
      );
    });

    await testCase('Manager cannot view unrelated employees, and Employees cannot access others via IDOR', async () => {
      // mgrAlpha (ordinary member of Project Beta) cannot view empUnrelated (member of Project Beta)
      const mgrUnrelated = await fetch(`${BASE_URL}/employees/${empUnrelated.userId}`, {
        headers: { Authorization: `Bearer ${mgrAlpha.token}` },
      });
      assert.equal(mgrUnrelated.status, 403);

      // Employee can view own ID, rejected on another ID
      const selfById = await fetch(`${BASE_URL}/employees/${empDirectOnly.userId}`, {
        headers: { Authorization: `Bearer ${empDirectOnly.token}` },
      });
      assert.equal(selfById.status, 200);

      const otherById = await fetch(`${BASE_URL}/employees/${empBoth.userId}`, {
        headers: { Authorization: `Bearer ${empDirectOnly.token}` },
      });
      assert.equal(otherById.status, 403);

      // Manager cannot edit employee profiles or reporting relationships via PATCH /employees/:id
      const mgrEditAttempt = await fetch(`${BASE_URL}/employees/${empDirectOnly.userId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${mgrAlpha.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Manager Edited Name', employmentType: 'INTERN' }),
      });
      assert.equal(mgrEditAttempt.status, 403);
    });

    // ------------------------------------------------------------------------
    // Suite 4: Employee Self-Service Profile & Strict Privilege-Escalation Defense
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 4: Self-Service Profile, Mass-Assignment & Audit Logging ---');

    await testCase('Employee can update permitted name and email via PATCH /employees/me with audit logging', async () => {
      const updatedEmail = `charlie-updated@${TEST_DOMAIN}`;
      const res = await fetch(`${BASE_URL}/employees/me`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${empDirectOnly.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fullName: 'Charlie Direct Renamed',
          email: updatedEmail,
        }),
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.data.user.fullName, 'Charlie Direct Renamed');
      assert.equal(body.data.user.email, updatedEmail);
      assert.equal(body.data.user.globalRole, 'EMPLOYEE');
      assert.equal(body.data.user.passwordHash, undefined);
      assert.equal((body.data.user as any).managerAssignmentVersion, undefined);
      assert.ok(body.data.token, 'Expected refreshed JWT token when email changed');

      // Audit log entry recorded
      const selfLogs = await HrAuditLog.find({
        targetUserId: empDirectOnly.userId,
        action: 'SELF_PROFILE_UPDATED',
      }).lean();
      assert.equal(selfLogs.length, 1);
      assert.deepEqual(selfLogs[0].metadata.changedFields, ['fullName', 'email']);

      // Re-submitting identical values does NOT create a duplicate audit log entry
      const noopRes = await fetch(`${BASE_URL}/employees/me`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${body.data.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fullName: 'Charlie Direct Renamed' }),
      });
      assert.equal(noopRes.status, 200);
      const selfLogsAfter = await HrAuditLog.find({
        targetUserId: empDirectOnly.userId,
        action: 'SELF_PROFILE_UPDATED',
      }).lean();
      assert.equal(selfLogsAfter.length, 1, 'No-op save must not create duplicate audit log');
    });

    await testCase('Self-service duplicate email rejected (409) and protected/unknown fields strictly blocked (400)', async () => {
      // Duplicate email
      const dupRes = await fetch(`${BASE_URL}/employees/me`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${empProjectOnly.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email: `evan@${TEST_DOMAIN}` }),
      });
      assert.equal(dupRes.status, 409);
      assert.equal((await dupRes.json()).error?.code, 'DUPLICATE_EMAIL');

      // Attempt to inject protected fields via strict Zod
      const forbiddenPayloads = [
        { fullName: 'Escalation', globalRole: 'ADMIN' },
        { isActive: false },
        { employeeCode: 'EMP-0001' },
        { reportingManagerId: mgrBeta.userId },
        { joiningDate: '2020-01-01' },
        { employmentType: 'CONTRACT' },
        { employmentStatus: 'INACTIVE' },
        { mustChangePassword: true },
        { passwordHash: 'hacked' },
        { phoneNumber: '555-1234' },
        {},
      ];

      for (const payload of forbiddenPayloads) {
        const res = await fetch(`${BASE_URL}/employees/me`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${empProjectOnly.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        });
        assert.equal(
          res.status,
          400,
          `Expected 400 VALIDATION_ERROR for payload ${JSON.stringify(payload)}, got ${res.status}`
        );
        assert.equal((await res.json()).error?.code, 'VALIDATION_ERROR');
      }

      // Employee direct PATCH on /employees/:id rejected (403)
      const directAdminEndpointRes = await fetch(`${BASE_URL}/employees/${empProjectOnly.userId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${empProjectOnly.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fullName: 'Bypass Attempt' }),
      });
      assert.equal(directAdminEndpointRes.status, 403);

      // Unauthenticated requests to /employees and /employees/me are rejected (401)
      const unauthDir = await fetch(`${BASE_URL}/employees`);
      assert.equal(unauthDir.status, 401);
      const unauthMe = await fetch(`${BASE_URL}/employees/me`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Unauth' }),
      });
      assert.equal(unauthMe.status, 401);

      // Malformed ObjectId on /:id rejected cleanly (400 INVALID_ID)
      const badIdRes = await fetch(`${BASE_URL}/employees/invalid-id-123`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(badIdRes.status, 400);
      assert.equal((await badIdRes.json()).error?.code, 'INVALID_ID');

      // Verify empProjectOnly database state unchanged
      const prof = await EmployeeProfile.findOne({ userId: empProjectOnly.userId }).lean();
      assert.equal(prof?.employmentType, 'CONTRACT');
      assert.equal(prof?.reportingManagerId, null);
    });

    await testCase('Existing HR profile updates also audit field changes without breaking project permissions', async () => {
      const hrEditRes = await fetch(`${BASE_URL}/employees/${empProjectOnly.userId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${hr.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fullName: 'Diana Project Updated',
          employmentType: 'FULL_TIME',
        }),
      });
      assert.equal(hrEditRes.status, 200);

      const editLogs = await HrAuditLog.find({
        targetUserId: empProjectOnly.userId,
        action: 'EMPLOYEE_PROFILE_UPDATED',
      }).lean();
      assert.equal(editLogs.length, 1);
      assert.ok((editLogs[0].metadata.changedFields as string[]).includes('fullName'));
      assert.ok((editLogs[0].metadata.changedFields as string[]).includes('employmentType'));

      // Verify HR_MANAGER still cannot access private project board or tasks (existing project isolation preserved)
      const hrProjectRes = await fetch(`${BASE_URL}/projects/${projAlphaId}`, {
        headers: { Authorization: `Bearer ${hr.token}` },
      });
      assert.equal(hrProjectRes.status, 404);
    });

    // ------------------------------------------------------------------------
    // Suite 5: Phase 2.1 — Employee ID Existence Oracle Prevention
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 5: Phase 2.1 — Employee ID Existence Oracle Hardening ---');

    await testCase('Nonexistent ObjectId returns 403 FORBIDDEN identically to unauthorized existing ID for EMPLOYEE and MANAGER, while returning 404 for ADMIN and HR_MANAGER', async () => {
      const nonexistentId = new mongoose.Types.ObjectId().toString();

      // 1. EMPLOYEE: nonexistent ObjectId vs existing unauthorized employee -> identical 403 FORBIDDEN
      const [empNonexistRes, empUnauthExistingRes] = await Promise.all([
        fetch(`${BASE_URL}/employees/${nonexistentId}`, {
          headers: { Authorization: `Bearer ${empDirectOnly.token}` },
        }),
        fetch(`${BASE_URL}/employees/${empBoth.userId}`, {
          headers: { Authorization: `Bearer ${empDirectOnly.token}` },
        }),
      ]);
      const empNonexistBody = await empNonexistRes.json();
      const empUnauthExistingBody = await empUnauthExistingRes.json();

      assert.equal(empNonexistRes.status, 403);
      assert.equal(empUnauthExistingRes.status, 403);
      assert.equal(empNonexistBody.error?.code, 'FORBIDDEN');
      assert.equal(empNonexistBody.error?.code, empUnauthExistingBody.error?.code);
      assert.equal(empNonexistBody.error?.message, empUnauthExistingBody.error?.message);

      // 2. MANAGER: nonexistent ObjectId vs existing unrelated employee -> identical 403 FORBIDDEN
      const [mgrNonexistRes, mgrUnauthExistingRes] = await Promise.all([
        fetch(`${BASE_URL}/employees/${nonexistentId}`, {
          headers: { Authorization: `Bearer ${mgrAlpha.token}` },
        }),
        fetch(`${BASE_URL}/employees/${empUnrelated.userId}`, {
          headers: { Authorization: `Bearer ${mgrAlpha.token}` },
        }),
      ]);
      const mgrNonexistBody = await mgrNonexistRes.json();
      const mgrUnauthExistingBody = await mgrUnauthExistingRes.json();

      assert.equal(mgrNonexistRes.status, 403);
      assert.equal(mgrUnauthExistingRes.status, 403);
      assert.equal(mgrNonexistBody.error?.code, 'FORBIDDEN');
      assert.equal(mgrNonexistBody.error?.code, mgrUnauthExistingBody.error?.code);
      assert.equal(mgrNonexistBody.error?.message, mgrUnauthExistingBody.error?.message);

      // 3. ADMIN & HR_MANAGER: nonexistent valid ObjectId still returns 404 EMPLOYEE_NOT_FOUND
      for (const privToken of [adminToken, hr.token]) {
        const notFoundRes = await fetch(`${BASE_URL}/employees/${nonexistentId}`, {
          headers: { Authorization: `Bearer ${privToken}` },
        });
        const notFoundBody = await notFoundRes.json();
        assert.equal(notFoundRes.status, 404);
        assert.equal(notFoundBody.error?.code, 'EMPLOYEE_NOT_FOUND');
      }

      // 4. Legitimate access preserved: Employee self (both User._id and EmployeeProfile._id), Manager report/member, Admin & HR
      const ownProfDoc = await EmployeeProfile.findOne({ userId: empDirectOnly.userId }).lean();
      assert.ok(ownProfDoc !== null);

      const empSelfUserIdRes = await fetch(`${BASE_URL}/employees/${empDirectOnly.userId}`, {
        headers: { Authorization: `Bearer ${empDirectOnly.token}` },
      });
      assert.equal(empSelfUserIdRes.status, 200);

      const empSelfProfileIdRes = await fetch(
        `${BASE_URL}/employees/${ownProfDoc!._id.toString()}`,
        { headers: { Authorization: `Bearer ${empDirectOnly.token}` } }
      );
      assert.equal(empSelfProfileIdRes.status, 200);

      const mgrAuthorizedRes = await fetch(`${BASE_URL}/employees/${empProjectOnly.userId}`, {
        headers: { Authorization: `Bearer ${mgrAlpha.token}` },
      });
      assert.equal(mgrAuthorizedRes.status, 200);

      const adminAuthorizedRes = await fetch(`${BASE_URL}/employees/${empUnrelated.userId}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(adminAuthorizedRes.status, 200);

      const hrAuthorizedRes = await fetch(`${BASE_URL}/employees/${empUnrelated.userId}`, {
        headers: { Authorization: `Bearer ${hr.token}` },
      });
      assert.equal(hrAuthorizedRes.status, 200);

      // 5. Malformed ID still returns 400 INVALID_ID for all roles
      for (const t of [adminToken, mgrAlpha.token, empDirectOnly.token]) {
        const malformedRes = await fetch(`${BASE_URL}/employees/bad-object-id`, {
          headers: { Authorization: `Bearer ${t}` },
        });
        assert.equal(malformedRes.status, 400);
        assert.equal((await malformedRes.json()).error?.code, 'INVALID_ID');
      }
    });

    // ------------------------------------------------------------------------
    // Suite 6: Phase 2.1 — Default Server-Side Directory Pagination
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 6: Phase 2.1 — Default Directory Pagination & Validation ---');

    await testCase('Directory enforces default page=1 limit=20 when omitted, supports explicit page/limit, max 100, and Manager scoped pagination', async () => {
      // Seed 24 additional employees reporting to mgrBeta so both Admin/HR AND Manager exceed 20 records
      const bulkUsers = await User.insertMany(
        Array.from({ length: 24 }, (_, idx) => ({
          email: `pag-emp-${String(idx + 1).padStart(2, '0')}@${TEST_DOMAIN}`,
          fullName: `Paginated Member ${String(idx + 1).padStart(2, '0')}`,
          passwordHash: pwdHash,
          globalRole: 'EMPLOYEE',
          isActive: idx % 4 !== 0, // includes both active & inactive records
          mustChangePassword: false,
        }))
      );

      await EmployeeProfile.insertMany(
        bulkUsers.map((u, idx) => ({
          userId: u._id,
          employeeCode: `EMP-95${String(idx + 1).padStart(2, '0')}`,
          reportingManagerId: mgrBeta.userId,
          joiningDate: new Date(`2024-08-${String((idx % 28) + 1).padStart(2, '0')}`),
          employmentStatus: idx % 4 !== 0 ? 'ACTIVE' : 'INACTIVE',
          employmentType: idx % 2 === 0 ? 'PART_TIME' : 'FULL_TIME',
        }))
      );

      // 1. No pagination params -> defaults strictly to page=1, limit=20 (never unbounded)
      const defaultRes = await fetch(
        `${BASE_URL}/employees?search=${encodeURIComponent(TEST_DOMAIN)}`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      assert.equal(defaultRes.status, 200);
      const defaultBody = await defaultRes.json();
      assert.equal(defaultBody.data.employees.length, 20);
      assert.equal(defaultBody.data.pagination.page, 1);
      assert.equal(defaultBody.data.pagination.limit, 20);
      assert.ok(defaultBody.data.pagination.total >= 33);
      assert.equal(defaultBody.data.total, defaultBody.data.pagination.total);
      assert.equal(
        defaultBody.data.pagination.totalPages,
        Math.ceil(defaultBody.data.pagination.total / 20)
      );

      // 2. Page specified without limit -> uses default limit=20
      const page2Res = await fetch(
        `${BASE_URL}/employees?search=${encodeURIComponent(TEST_DOMAIN)}&page=2`,
        { headers: { Authorization: `Bearer ${hr.token}` } }
      );
      assert.equal(page2Res.status, 200);
      const page2Body = await page2Res.json();
      assert.equal(page2Body.data.pagination.page, 2);
      assert.equal(page2Body.data.pagination.limit, 20);
      assert.equal(
        page2Body.data.employees.length,
        defaultBody.data.pagination.total - 20
      );

      // Verify zero overlap between page 1 and page 2 IDs
      const p1Ids = new Set(defaultBody.data.employees.map((e: any) => e.user._id));
      for (const item of page2Body.data.employees) {
        assert.ok(!p1Ids.has(item.user._id), 'Page 2 must not duplicate records from Page 1');
      }

      // 3. Limit specified without page -> defaults to page=1
      const limit5Res = await fetch(
        `${BASE_URL}/employees?search=${encodeURIComponent(TEST_DOMAIN)}&limit=5`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      assert.equal(limit5Res.status, 200);
      const limit5Body = await limit5Res.json();
      assert.equal(limit5Body.data.pagination.page, 1);
      assert.equal(limit5Body.data.pagination.limit, 5);
      assert.equal(limit5Body.data.employees.length, 5);

      // 4. Max limit boundary: limit=100 succeeds, limit=101 rejected (400)
      const maxOkRes = await fetch(`${BASE_URL}/employees?limit=100`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(maxOkRes.status, 200);
      assert.equal((await maxOkRes.json()).data.pagination.limit, 100);

      for (const badQuery of [
        'limit=101',
        'limit=500',
        'limit=0',
        'limit=-5',
        'limit=abc',
        'page=0',
        'page=-2',
        'page=1.5',
        'page=xyz',
      ]) {
        const badRes = await fetch(`${BASE_URL}/employees?${badQuery}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        assert.equal(
          badRes.status,
          400,
          `Expected 400 VALIDATION_ERROR for ?${badQuery}, got ${badRes.status}`
        );
        assert.equal((await badRes.json()).error?.code, 'VALIDATION_ERROR');
      }

      // 5. Search + employmentType filter + sort combined with pagination
      const filteredPagRes = await fetch(
        `${BASE_URL}/employees?search=${encodeURIComponent('pag-emp-')}&employmentType=PART_TIME&sortBy=fullName&sortOrder=asc&page=2&limit=5`,
        { headers: { Authorization: `Bearer ${hr.token}` } }
      );
      assert.equal(filteredPagRes.status, 200);
      const filteredPagBody = await filteredPagRes.json();
      assert.equal(filteredPagBody.data.pagination.total, 12);
      assert.equal(filteredPagBody.data.pagination.totalPages, 3);
      assert.equal(filteredPagBody.data.pagination.page, 2);
      assert.equal(filteredPagBody.data.employees.length, 5);

      // 6. Manager-scoped pagination (mgrBeta has 25 direct reports + 3 managed project members = 28 total; empBoth excluded)
      const mgrDefaultRes = await fetch(`${BASE_URL}/employees`, {
        headers: { Authorization: `Bearer ${mgrBeta.token}` },
      });
      assert.equal(mgrDefaultRes.status, 200);
      const mgrDefaultBody = await mgrDefaultRes.json();
      assert.equal(mgrDefaultBody.data.pagination.page, 1);
      assert.equal(mgrDefaultBody.data.pagination.limit, 20);
      assert.equal(mgrDefaultBody.data.pagination.total, 28);
      assert.equal(mgrDefaultBody.data.pagination.totalPages, 2);
      assert.equal(mgrDefaultBody.data.employees.length, 20);

      const mgrPage2Res = await fetch(`${BASE_URL}/employees?page=2`, {
        headers: { Authorization: `Bearer ${mgrBeta.token}` },
      });
      assert.equal(mgrPage2Res.status, 200);
      const mgrPage2Body = await mgrPage2Res.json();
      assert.equal(mgrPage2Body.data.employees.length, 8);
      assert.equal(mgrPage2Body.data.pagination.total, 28);
      for (const item of [...mgrDefaultBody.data.employees, ...mgrPage2Body.data.employees]) {
        assert.notEqual(
          item.user._id,
          empBoth.userId,
          'Manager pagination must never leak out-of-scope employees'
        );
      }

      // 7. Out-of-range valid page returns empty slice cleanly with accurate metadata
      const emptyPageRes = await fetch(
        `${BASE_URL}/employees?search=${encodeURIComponent(TEST_DOMAIN)}&page=99&limit=20`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      assert.equal(emptyPageRes.status, 200);
      const emptyPageBody = await emptyPageRes.json();
      assert.equal(emptyPageBody.data.employees.length, 0);
      assert.equal(emptyPageBody.data.pagination.page, 99);
      assert.equal(emptyPageBody.data.pagination.total, defaultBody.data.pagination.total);
    });

    console.log('\n================================================================');
    console.log(`Phase 2 Test Summary: ${passed} Passed, ${failed} Failed`);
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
  console.error('❌ Phase 2 test suite crashed:', err);
  process.exit(1);
});
