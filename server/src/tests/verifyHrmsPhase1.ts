process.env.NODE_ENV = 'test';

import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { io as ioc, Socket as ClientSocket } from 'socket.io-client';
import { app } from '../app';
import {
  connectTestDatabase,
  disconnectDatabase,
  assertTestDatabaseConnection,
} from '../config/database';
import { initSocketServer, getIO } from '../sockets';
import { User } from '../models/User';
import { EmployeeProfile } from '../models/EmployeeProfile';
import { HrAuditLog } from '../models/HrAuditLog';
import { Project } from '../models/Project';
import { ProjectMembership } from '../models/ProjectMembership';
import { Conversation } from '../models/Conversation';
import { ActivityLog } from '../models/ActivityLog';
import { env } from '../config/env';
import { hashPassword } from '../utils/password';
import { signToken } from '../utils/jwt';
import { runPhase1Migration } from '../scripts/migratePhase1';

const TEST_PORT = 5079;
const BASE_URL = `http://localhost:${TEST_PORT}/api/v1`;
const SOCKET_URL = `http://localhost:${TEST_PORT}`;
const TEST_DOMAIN = 'hrms-p1-test.com';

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
  const projects = await Project.find({ key: /^P1HR/ }).select('_id');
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
  console.log('WorkSpace Phase 1 — Role Model, Auth & Employee Foundation Tests');
  console.log('================================================================\n');

  await connectTestDatabase();
  assertTestDatabaseConnection();
  await cleanup();

  const server = http.createServer(app);
  initSocketServer(server);
  await new Promise<void>((resolve) => server.listen(TEST_PORT, () => resolve()));
  console.log(`Test HTTP + Socket.IO server listening on ${BASE_URL}\n`);

  const activeSockets: ClientSocket[] = [];

  try {
    const pwdHash = await hashPassword('MasterPass123!');

    const adminUser = await User.create({
      email: `admin@${TEST_DOMAIN}`,
      fullName: 'Phase1 Admin',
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

    // ------------------------------------------------------------------------
    // Suite 1: Public Registration Rejection & Account Provisioning Matrix
    // ------------------------------------------------------------------------
    console.log('--- Suite 1: Public Registration Rejection & Account Creation ---');

    await testCase('Public registration endpoint rejects requests with 403 PUBLIC_REGISTRATION_DISABLED', async () => {
      const res = await fetch(`${BASE_URL}/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Public Visitor',
          email: `visitor@${TEST_DOMAIN}`,
          password: 'ValidPassword123!',
        }),
      });
      const body = await res.json();
      assert.equal(res.status, 403);
      assert.equal(body.error?.code, 'PUBLIC_REGISTRATION_DISABLED');
      const created = await User.findOne({ email: `visitor@${TEST_DOMAIN}` });
      assert.equal(created, null);
    });

    let hrId = '';
    let hrToken = '';
    let mgr1Id = '';
    let mgr2Id = '';
    let mgr3Id = '';
    let emp1Id = '';
    const tempPwd = 'TempSecret123!';

    await testCase('Admin can create HR_MANAGER with EmployeeProfile & mustChangePassword=true', async () => {
      const res = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fullName: 'HR Leader',
          email: `hr1@${TEST_DOMAIN}`,
          globalRole: 'HR_MANAGER',
          temporaryPassword: tempPwd,
        }),
      });
      const body = await res.json();
      assert.equal(res.status, 201);
      assert.equal(body.data.user.globalRole, 'HR_MANAGER');
      assert.equal(body.data.user.mustChangePassword, true);
      assert.equal(body.data.user.passwordHash, undefined);
      assert.equal(body.data.user.temporaryPassword, undefined);
      assert.ok(body.data.employeeProfile?.employeeCode?.startsWith('EMP-'));
      hrId = body.data.user._id;
    });

    await testCase('Admin can create MANAGER and EMPLOYEE accounts', async () => {
      const m1Res = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Manager One',
          email: `mgr1@${TEST_DOMAIN}`,
          globalRole: 'MANAGER',
          temporaryPassword: tempPwd,
        }),
      });
      const m1Body = await m1Res.json();
      assert.equal(m1Res.status, 201);
      assert.equal(m1Body.data.user.globalRole, 'MANAGER');
      mgr1Id = m1Body.data.user._id;

      const e1Res = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Employee One',
          email: `emp1@${TEST_DOMAIN}`,
          globalRole: 'EMPLOYEE',
          temporaryPassword: tempPwd,
        }),
      });
      const e1Body = await e1Res.json();
      assert.equal(e1Res.status, 201);
      assert.equal(e1Body.data.user.globalRole, 'EMPLOYEE');
      emp1Id = e1Body.data.user._id;
    });

    await testCase('Admin cannot create ADMIN via /api/v1/employees', async () => {
      const res = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Rogue Admin',
          email: `rogue-admin@${TEST_DOMAIN}`,
          globalRole: 'ADMIN',
          temporaryPassword: tempPwd,
        }),
      });
      assert.equal(res.status, 403);
    });

    // ------------------------------------------------------------------------
    // Suite 2: Mandatory Password Change Workflow (REST + Socket.IO)
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 2: Mandatory Password Change Enforcement ---');

    await testCase('Newly created user blocked from protected APIs and Socket.IO until password changed', async () => {
      const loginRes = await fetch(`${BASE_URL}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: `hr1@${TEST_DOMAIN}`, password: tempPwd }),
      });
      const loginBody = await loginRes.json();
      assert.equal(loginRes.status, 200);
      assert.equal(loginBody.data.user.mustChangePassword, true);
      assert.equal(loginBody.data.user.passwordHash, undefined);
      hrToken = loginBody.data.token;

      // Protected route blocked
      const blockedEmpRes = await fetch(`${BASE_URL}/employees`, {
        headers: { Authorization: `Bearer ${hrToken}` },
      });
      const blockedEmpBody = await blockedEmpRes.json();
      assert.equal(blockedEmpRes.status, 403);
      assert.equal(blockedEmpBody.error?.code, 'PASSWORD_CHANGE_REQUIRED');

      // Socket.IO handshake blocked while mustChangePassword === true
      const socketErr = await new Promise<Error | null>((resolve) => {
        const s = ioc(SOCKET_URL, {
          auth: { token: hrToken },
          transports: ['websocket'],
          reconnection: false,
        });
        s.on('connect', () => {
          s.disconnect();
          resolve(null);
        });
        s.on('connect_error', (err) => {
          s.disconnect();
          resolve(err);
        });
      });
      assert.ok(socketErr !== null, 'Socket connection must fail when mustChangePassword is true');
    });

    await testCase('Password change rejects wrong currentPassword and same password, then unlocks access', async () => {
      // Wrong current password
      const wrongRes = await fetch(`${BASE_URL}/auth/change-password`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: 'WrongPassword1!',
          newPassword: 'NewHrPassword123!',
        }),
      });
      assert.equal(wrongRes.status, 400);

      // Same password
      const sameRes = await fetch(`${BASE_URL}/auth/change-password`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: tempPwd,
          newPassword: tempPwd,
        }),
      });
      assert.equal(sameRes.status, 400);

      // Valid password change
      const okRes = await fetch(`${BASE_URL}/auth/change-password`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: tempPwd,
          newPassword: 'NewHrPassword123!',
        }),
      });
      const okBody = await okRes.json();
      assert.equal(okRes.status, 200);
      assert.equal(okBody.data.user.mustChangePassword, false);
      assert.equal(okBody.data.user.passwordHash, undefined);

      // Now /employees is accessible to HR_MANAGER
      const listRes = await fetch(`${BASE_URL}/employees`, {
        headers: { Authorization: `Bearer ${hrToken}` },
      });
      assert.equal(listRes.status, 200);
      const listBody = await listRes.json();
      for (const item of listBody.data.employees) {
        assert.equal(item.user.passwordHash, undefined, 'passwordHash must never be returned');
      }
    });

    // Complete password change for mgr1 and emp1
    await User.updateMany(
      { _id: { $in: [mgr1Id, emp1Id] } },
      { $set: { mustChangePassword: false } }
    );
    const mgr1Token = signToken({
      userId: mgr1Id,
      email: `mgr1@${TEST_DOMAIN}`,
      globalRole: 'MANAGER',
    });
    const emp1Token = signToken({
      userId: emp1Id,
      email: `emp1@${TEST_DOMAIN}`,
      globalRole: 'EMPLOYEE',
    });

    // ------------------------------------------------------------------------
    // Suite 3: HR_MANAGER / MANAGER / EMPLOYEE Account Creation Restrictions
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 3: Role-Based Account Creation & Validation ---');

    await testCase('HR_MANAGER can create EMPLOYEE and MANAGER, but NOT HR_MANAGER or ADMIN', async () => {
      const m2Res = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Manager Two',
          email: `mgr2@${TEST_DOMAIN}`,
          globalRole: 'MANAGER',
          temporaryPassword: tempPwd,
        }),
      });
      assert.equal(m2Res.status, 201);
      mgr2Id = (await m2Res.json()).data.user._id;

      const e2Res = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Employee Two',
          email: `emp2@${TEST_DOMAIN}`,
          globalRole: 'EMPLOYEE',
          temporaryPassword: tempPwd,
        }),
      });
      assert.equal(e2Res.status, 201);

      const hrAttempt = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Forbidden HR',
          email: `hr-bad@${TEST_DOMAIN}`,
          globalRole: 'HR_MANAGER',
          temporaryPassword: tempPwd,
        }),
      });
      assert.equal(hrAttempt.status, 403);

      const adminAttempt = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Forbidden Admin',
          email: `admin-bad@${TEST_DOMAIN}`,
          globalRole: 'ADMIN',
          temporaryPassword: tempPwd,
        }),
      });
      assert.equal(adminAttempt.status, 403);
    });

    await testCase('MANAGER and EMPLOYEE cannot create accounts (403 FORBIDDEN)', async () => {
      const mgrAttempt = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgr1Token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Unauthorized Create',
          email: `unauth1@${TEST_DOMAIN}`,
          globalRole: 'EMPLOYEE',
          temporaryPassword: tempPwd,
        }),
      });
      assert.equal(mgrAttempt.status, 403);

      const empAttempt = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${emp1Token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Unauthorized Create 2',
          email: `unauth2@${TEST_DOMAIN}`,
          globalRole: 'EMPLOYEE',
          temporaryPassword: tempPwd,
        }),
      });
      assert.equal(empAttempt.status, 403);
    });

    await testCase('Duplicate email (409) and invalid role (400) are rejected', async () => {
      const dupRes = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Dup Email',
          email: `emp1@${TEST_DOMAIN}`,
          globalRole: 'EMPLOYEE',
          temporaryPassword: tempPwd,
        }),
      });
      assert.equal(dupRes.status, 409);

      const badRoleRes = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Bad Role',
          email: `badrole@${TEST_DOMAIN}`,
          globalRole: 'SUPERUSER',
          temporaryPassword: tempPwd,
        }),
      });
      assert.equal(badRoleRes.status, 400);
    });

    // ------------------------------------------------------------------------
    // Suite 4: EmployeeProfile Concurrency, Uniqueness & Ownership
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 4: EmployeeProfile Code Uniqueness & Access Control ---');

    await testCase('Concurrent account creations generate strictly unique employeeCodes', async () => {
      const concurrentRequests = Array.from({ length: 5 }, (_, idx) =>
        fetch(`${BASE_URL}/employees`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: `Concurrent User ${idx}`,
            email: `concur-${idx}@${TEST_DOMAIN}`,
            globalRole: 'EMPLOYEE',
            temporaryPassword: tempPwd,
          }),
        }).then((r) => r.json().then((b) => ({ status: r.status, body: b })))
      );

      const results = await Promise.all(concurrentRequests);
      for (const r of results) {
        assert.equal(r.status, 201, `Expected 201, got ${r.status}`);
      }
      const codes = results.map((r) => r.body.data.employeeProfile.employeeCode);
      const uniqueCodes = new Set(codes);
      assert.equal(uniqueCodes.size, 5, `Expected 5 unique employee codes, got ${codes.join(', ')}`);
    });

    await testCase('Duplicate EmployeeProfile for same userId is prevented by DB unique index', async () => {
      let dupError: any = null;
      try {
        await EmployeeProfile.create({
          userId: new mongoose.Types.ObjectId(emp1Id),
          employeeCode: 'EMP-999999',
          employmentStatus: 'ACTIVE',
        });
      } catch (err) {
        dupError = err;
      }
      assert.ok(dupError && dupError.code === 11000, 'Duplicate userId profile must throw E11000');
    });

    // ------------------------------------------------------------------------
    // Suite 5: Reporting Manager Validation, Cycle Detection & Project Isolation
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 5: Reporting Manager Relationships & Cycle Prevention ---');

    // Create mgr3 for 3-node cycle tests and clear mustChangePassword for mgr2
    const m3Res = await fetch(`${BASE_URL}/employees`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Manager Three',
        email: `mgr3@${TEST_DOMAIN}`,
        globalRole: 'MANAGER',
        temporaryPassword: tempPwd,
      }),
    });
    mgr3Id = (await m3Res.json()).data.user._id;
    await User.updateMany(
      { _id: { $in: [mgr2Id, mgr3Id] } },
      { $set: { mustChangePassword: false } }
    );
    const mgr2Token = signToken({
      userId: mgr2Id,
      email: `mgr2@${TEST_DOMAIN}`,
      globalRole: 'MANAGER',
    });

    await testCase('Admin and HR_MANAGER can assign a MANAGER as reporting manager', async () => {
      const res = await fetch(`${BASE_URL}/employees/${emp1Id}/reporting-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportingManagerId: mgr1Id }),
      });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.data.employeeProfile.reportingManagerId, mgr1Id);
    });

    await testCase('Assigning EMPLOYEE, HR_MANAGER, ADMIN, or self as reporting manager is rejected', async () => {
      // Self-assignment
      const selfRes = await fetch(`${BASE_URL}/employees/${mgr1Id}/reporting-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportingManagerId: mgr1Id }),
      });
      assert.equal(selfRes.status, 400);
      assert.equal((await selfRes.json()).error?.code, 'SELF_REPORTING_MANAGER');

      // EMPLOYEE as reporting manager
      const empMgrRes = await fetch(`${BASE_URL}/employees/${emp1Id}/reporting-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportingManagerId: emp1Id }),
      });
      assert.equal(empMgrRes.status, 400);

      // HR_MANAGER as reporting manager
      const hrMgrRes = await fetch(`${BASE_URL}/employees/${emp1Id}/reporting-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportingManagerId: hrId }),
      });
      assert.equal(hrMgrRes.status, 400);
      assert.equal((await hrMgrRes.json()).error?.code, 'INVALID_REPORTING_MANAGER');

      // ADMIN as reporting manager
      const admMgrRes = await fetch(`${BASE_URL}/employees/${emp1Id}/reporting-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportingManagerId: adminUser._id.toString() }),
      });
      assert.equal(admMgrRes.status, 400);
    });

    await testCase('Circular reporting relationships (2-node and 3-node cycles) are rejected', async () => {
      // mgr2 -> reports to mgr1
      const r1 = await fetch(`${BASE_URL}/employees/${mgr2Id}/reporting-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportingManagerId: mgr1Id }),
      });
      assert.equal(r1.status, 200);

      // mgr3 -> reports to mgr2
      const r2 = await fetch(`${BASE_URL}/employees/${mgr3Id}/reporting-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportingManagerId: mgr2Id }),
      });
      assert.equal(r2.status, 200);

      // Cycle attempt: mgr1 -> reports to mgr2 (2-node cycle)
      const cycle2 = await fetch(`${BASE_URL}/employees/${mgr1Id}/reporting-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportingManagerId: mgr2Id }),
      });
      assert.equal(cycle2.status, 400);
      assert.equal((await cycle2.json()).error?.code, 'REPORTING_CYCLE');

      // Cycle attempt: mgr1 -> reports to mgr3 (3-node cycle: mgr1 -> mgr3 -> mgr2 -> mgr1)
      const cycle3 = await fetch(`${BASE_URL}/employees/${mgr1Id}/reporting-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportingManagerId: mgr3Id }),
      });
      assert.equal(cycle3.status, 400);
      assert.equal((await cycle3.json()).error?.code, 'REPORTING_CYCLE');
    });

    await testCase('Unauthorized users cannot change reporting relationships; profile BOLA enforced', async () => {
      const unauthPatch = await fetch(`${BASE_URL}/employees/${emp1Id}/reporting-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${mgr1Token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportingManagerId: mgr2Id }),
      });
      assert.equal(unauthPatch.status, 403);

      // mgr1 CAN view direct report emp1, mgr2 CANNOT view emp1
      const mgr1View = await fetch(`${BASE_URL}/employees/${emp1Id}`, {
        headers: { Authorization: `Bearer ${mgr1Token}` },
      });
      assert.equal(mgr1View.status, 200);

      const mgr2View = await fetch(`${BASE_URL}/employees/${emp1Id}`, {
        headers: { Authorization: `Bearer ${mgr2Token}` },
      });
      assert.equal(mgr2View.status, 403);

      // emp1 can view /employees/me, but NOT mgr1's profile
      const empSelf = await fetch(`${BASE_URL}/employees/me`, {
        headers: { Authorization: `Bearer ${emp1Token}` },
      });
      assert.equal(empSelf.status, 200);

      const empOther = await fetch(`${BASE_URL}/employees/${mgr1Id}`, {
        headers: { Authorization: `Bearer ${emp1Token}` },
      });
      assert.equal(empOther.status, 403);

      // mgr1 /my-team includes emp1 and mgr2, not mgr3
      const teamRes = await fetch(`${BASE_URL}/employees/my-team`, {
        headers: { Authorization: `Bearer ${mgr1Token}` },
      });
      assert.equal(teamRes.status, 200);
      const teamBody = await teamRes.json();
      const teamIds = teamBody.data.team.map((t: any) => t.user._id);
      assert.ok(teamIds.includes(emp1Id));
      assert.ok(teamIds.includes(mgr2Id));
      assert.ok(!teamIds.includes(mgr3Id));
    });

    // ------------------------------------------------------------------------
    // Suite 6: Project Regression, HR Isolation, Deactivation & Audit Logs
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 6: Project Regression, HR Restrictions & Audit Logs ---');

    let privateProjId = '';

    await testCase('Project creation requires MANAGER role and reporting relationships do not grant project access', async () => {
      // Cannot create project with EMPLOYEE as primaryManagerId
      const badProj = await fetch(`${BASE_URL}/projects`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Bad PM Project',
          key: 'P1HRBAD',
          primaryManagerId: emp1Id,
        }),
      });
      assert.equal(badProj.status, 400);
      assert.equal((await badProj.json()).error?.code, 'INVALID_PRIMARY_MANAGER');

      // HR_MANAGER cannot create project
      const hrProj = await fetch(`${BASE_URL}/projects`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'HR Forbidden Project',
          key: 'P1HRFORB',
          primaryManagerId: mgr1Id,
        }),
      });
      assert.equal(hrProj.status, 403);

      // Admin creates private project with mgr2 as PM
      const okProj = await fetch(`${BASE_URL}/projects`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Private HR Isolation Project',
          key: 'P1HRPRIV',
          primaryManagerId: mgr2Id,
        }),
      });
      assert.equal(okProj.status, 201);
      privateProjId = (await okProj.json()).data.project._id;

      // HR_MANAGER does NOT have automatic access to private project (404)
      const hrGetProj = await fetch(`${BASE_URL}/projects/${privateProjId}`, {
        headers: { Authorization: `Bearer ${hrToken}` },
      });
      assert.equal(hrGetProj.status, 404);

      // mgr1 is mgr2's reporting manager, yet mgr1 must NOT gain automatic access to mgr2's private project (404)
      const mgr1GetProj = await fetch(`${BASE_URL}/projects/${privateProjId}`, {
        headers: { Authorization: `Bearer ${mgr1Token}` },
      });
      assert.equal(mgr1GetProj.status, 404);

      // Changing reporting manager of emp1 does NOT create project membership
      const empMembership = await ProjectMembership.findOne({
        projectId: privateProjId,
        userId: emp1Id,
      });
      assert.equal(empMembership, null);
    });

    await testCase('User deactivation rejects inactive manager assignment, blocks API, and disconnects active Socket.IO', async () => {
      // Connect mgr3 socket first
      await new Promise<void>((resolve, reject) => {
        const mgr3Token = signToken({
          userId: mgr3Id,
          email: `mgr3@${TEST_DOMAIN}`,
          globalRole: 'MANAGER',
        });
        const sock = ioc(SOCKET_URL, {
          auth: { token: mgr3Token },
          transports: ['websocket'],
          reconnection: false,
        });
        activeSockets.push(sock);

        sock.on('connect', () => {
          resolve();
        });
        sock.on('connect_error', reject);
      });

      const mgr3Socket = activeSockets[activeSockets.length - 1];
      const disconnectPromise = new Promise<void>((resolve) => {
        mgr3Socket.on('disconnect', () => resolve());
      });

      // HR_MANAGER deactivates mgr3
      const deactRes = await fetch(`${BASE_URL}/employees/${mgr3Id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: false }),
      });
      assert.equal(deactRes.status, 200);
      assert.equal((await deactRes.json()).data.user.isActive, false);

      // Socket should be disconnected immediately
      await disconnectPromise;
      assert.equal(mgr3Socket.connected, false);

      // Inactive manager cannot be assigned as reporting manager
      const assignInactiveMgr = await fetch(`${BASE_URL}/employees/${emp1Id}/reporting-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportingManagerId: mgr3Id }),
      });
      assert.equal(assignInactiveMgr.status, 400);
      assert.equal((await assignInactiveMgr.json()).error?.code, 'INACTIVE_MANAGER');

      // Deactivated user login fails
      const deactLogin = await fetch(`${BASE_URL}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: `mgr3@${TEST_DOMAIN}`, password: tempPwd }),
      });
      assert.equal(deactLogin.status, 403);
    });

    await testCase('Self role change and HR_MANAGER role escalation are strictly prevented', async () => {
      // HR_MANAGER cannot change role
      const hrRoleChange = await fetch(`${BASE_URL}/employees/${emp1Id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ globalRole: 'MANAGER' }),
      });
      assert.equal(hrRoleChange.status, 403);

      // Admin cannot change own role
      const selfRoleChange = await fetch(`${BASE_URL}/employees/${adminUser._id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ globalRole: 'EMPLOYEE' }),
      });
      assert.equal(selfRoleChange.status, 403);

      // HR_MANAGER cannot modify another HR_MANAGER or ADMIN
      const hrModifyAdmin = await fetch(`${BASE_URL}/employees/${adminUser._id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Hacked Admin' }),
      });
      assert.equal(hrModifyAdmin.status, 403);
    });

    await testCase('HR audit logs record sensitive events without passwords and restrict access to ADMIN & HR_MANAGER', async () => {
      const empAuditRes = await fetch(`${BASE_URL}/employees/audit-logs`, {
        headers: { Authorization: `Bearer ${emp1Token}` },
      });
      assert.equal(empAuditRes.status, 403);

      const hrAuditRes = await fetch(`${BASE_URL}/employees/audit-logs`, {
        headers: { Authorization: `Bearer ${hrToken}` },
      });
      assert.equal(hrAuditRes.status, 200);
      const auditBody = await hrAuditRes.json();
      const serialized = JSON.stringify(auditBody);
      assert.ok(!serialized.includes(tempPwd), 'Temporary password must never appear in audit logs');
      assert.ok(!serialized.includes('NewHrPassword123!'), 'New password must never appear in audit logs');
      const actions = auditBody.data.auditLogs.map((l: any) => l.action);
      assert.ok(actions.includes('EMPLOYEE_ACCOUNT_CREATED'));
      assert.ok(actions.includes('PASSWORD_CHANGED'));
      assert.ok(actions.includes('REPORTING_MANAGER_ASSIGNED'));
      assert.ok(actions.includes('USER_DEACTIVATED'));
    });

    // ------------------------------------------------------------------------
    // Suite 7: Idempotent Database Migration Verification
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 7: Phase 1 Idempotent Migration Verification ---');

    await testCase('runPhase1Migration converts legacy USER to EMPLOYEE, creates profiles, and is idempotent', async () => {
      const legacyId = new mongoose.Types.ObjectId();
      await User.collection.insertOne({
        _id: legacyId,
        email: `legacy-user@${TEST_DOMAIN}`,
        passwordHash: pwdHash,
        fullName: 'Legacy User',
        avatarUrl: null,
        globalRole: 'USER',
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const firstRun = await runPhase1Migration();
      assert.ok(firstRun.usersMigratedToEmployee >= 1, 'Expected legacy USER to be migrated');
      assert.ok(firstRun.profilesCreated >= 1, 'Expected EmployeeProfile to be created for legacy user');

      const migratedUser = await User.findById(legacyId);
      assert.ok(migratedUser !== null);
      assert.equal(migratedUser!.globalRole, 'EMPLOYEE');
      assert.equal(migratedUser!.passwordHash, pwdHash, 'Password hash must be preserved');
      assert.equal(migratedUser!.mustChangePassword, false, 'Legacy user must not be forced to reset password');

      const legacyProfile = await EmployeeProfile.findOne({ userId: legacyId });
      assert.ok(legacyProfile !== null);
      assert.ok(legacyProfile!.employeeCode.startsWith('EMP-'));

      // Re-run migration: must be idempotent
      const secondRun = await runPhase1Migration();
      assert.equal(secondRun.usersMigratedToEmployee, 0);
      assert.equal(secondRun.profilesCreated, 0);
    });

    // ------------------------------------------------------------------------
    // Suite 8: Phase 1.1 — Manager Demotion & Deactivation Restrictions
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 8: Manager Demotion & Deactivation Restrictions ---');

    // Setup: mgrA (with direct report & managed project), mgrB (clean target), empSub (direct report)
    const mgrARes = await fetch(`${BASE_URL}/employees`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Restricted Manager A',
        email: `mgr-a@${TEST_DOMAIN}`,
        globalRole: 'MANAGER',
        temporaryPassword: tempPwd,
      }),
    });
    assert.equal(mgrARes.status, 201);
    const mgrAId = (await mgrARes.json()).data.user._id;

    const mgrBRes = await fetch(`${BASE_URL}/employees`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Clean Manager B',
        email: `mgr-b@${TEST_DOMAIN}`,
        globalRole: 'MANAGER',
        temporaryPassword: tempPwd,
      }),
    });
    assert.equal(mgrBRes.status, 201);
    const mgrBId = (await mgrBRes.json()).data.user._id;

    const empSubRes = await fetch(`${BASE_URL}/employees`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Direct Report Sub',
        email: `sub-emp@${TEST_DOMAIN}`,
        globalRole: 'EMPLOYEE',
        temporaryPassword: tempPwd,
        reportingManagerId: mgrAId,
      }),
    });
    assert.equal(empSubRes.status, 201);
    const empSubId = (await empSubRes.json()).data.user._id;

    const mgrAProjRes = await fetch(`${BASE_URL}/projects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Manager A Locked Project',
        key: 'P1HRLOCK',
        primaryManagerId: mgrAId,
      }),
    });
    assert.equal(mgrAProjRes.status, 201);
    const mgrAProjId = (await mgrAProjRes.json()).data.project._id;

    await testCase('Manager with both direct reports and managed projects cannot be demoted or deactivated (409)', async () => {
      const demoteBothRes = await fetch(`${BASE_URL}/employees/${mgrAId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ globalRole: 'EMPLOYEE' }),
      });
      const demoteBothBody = await demoteBothRes.json();
      assert.equal(demoteBothRes.status, 409);
      assert.equal(demoteBothBody.error?.code, 'MANAGER_REASSIGNMENT_REQUIRED');
      assert.ok(demoteBothBody.error.message.includes('direct report'));
      assert.ok(demoteBothBody.error.message.includes('P1HRLOCK'));

      const deactBothRes = await fetch(`${BASE_URL}/employees/${mgrAId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: false }),
      });
      assert.equal(deactBothRes.status, 409);

      // Verify HR_MANAGER cannot bypass restriction on deactivation
      const hrDeactRes = await fetch(`${BASE_URL}/employees/${mgrAId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: false }),
      });
      assert.equal(hrDeactRes.status, 409);

      // Verify state untouched
      const mgrADoc = await User.findById(mgrAId);
      assert.equal(mgrADoc?.globalRole, 'MANAGER');
      assert.equal(mgrADoc?.isActive, true);
    });

    await testCase('Ordinary profile updates on Manager with reports/projects still succeed', async () => {
      const ordinaryRes = await fetch(`${BASE_URL}/employees/${mgrAId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Restricted Manager A Updated',
          employmentType: 'CONTRACT',
        }),
      });
      assert.equal(ordinaryRes.status, 200);
      const body = await ordinaryRes.json();
      assert.equal(body.data.user.fullName, 'Restricted Manager A Updated');
      assert.equal(body.data.employeeProfile.employmentType, 'CONTRACT');
    });

    await testCase('Manager with only managed projects (after report reassignment) still cannot be demoted or deactivated', async () => {
      // Reassign direct report to mgrB
      const reassignRepRes = await fetch(`${BASE_URL}/employees/${empSubId}/reporting-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportingManagerId: mgrBId }),
      });
      assert.equal(reassignRepRes.status, 200);

      // Still manages project -> 409 on demotion & deactivation
      const demoteProjOnly = await fetch(`${BASE_URL}/employees/${mgrAId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ globalRole: 'EMPLOYEE' }),
      });
      assert.equal(demoteProjOnly.status, 409);

      const deactProjOnly = await fetch(`${BASE_URL}/employees/${mgrAId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: false }),
      });
      assert.equal(deactProjOnly.status, 409);
    });

    await testCase('Manager with only direct reports (after project reassignment) still cannot be demoted or deactivated', async () => {
      // Reassign managed project to mgrB
      const reassignProjRes = await fetch(`${BASE_URL}/projects/${mgrAProjId}/primary-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ primaryManagerId: mgrBId }),
      });
      assert.equal(reassignProjRes.status, 200);

      // Give mgrA a direct report again
      const reassignRepBack = await fetch(`${BASE_URL}/employees/${empSubId}/reporting-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportingManagerId: mgrAId }),
      });
      assert.equal(reassignRepBack.status, 200);

      const demoteRepOnly = await fetch(`${BASE_URL}/employees/${mgrAId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ globalRole: 'EMPLOYEE' }),
      });
      assert.equal(demoteRepOnly.status, 409);

      const deactRepOnly = await fetch(`${BASE_URL}/employees/${mgrAId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: false }),
      });
      assert.equal(deactRepOnly.status, 409);
    });

    await testCase('Reassigning all direct reports and managed projects allows demotion and deactivation', async () => {
      // Reassign remaining direct report to mgrB
      const clearRep = await fetch(`${BASE_URL}/employees/${empSubId}/reporting-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportingManagerId: mgrBId }),
      });
      assert.equal(clearRep.status, 200);

      // Unauthorized user (EMPLOYEE) still cannot demote mgrA
      const unauthDemote = await fetch(`${BASE_URL}/employees/${mgrAId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${emp1Token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ globalRole: 'EMPLOYEE' }),
      });
      assert.equal(unauthDemote.status, 403);

      // Admin demotes mgrA -> EMPLOYEE
      const demoteOk = await fetch(`${BASE_URL}/employees/${mgrAId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ globalRole: 'EMPLOYEE' }),
      });
      assert.equal(demoteOk.status, 200);
      assert.equal((await demoteOk.json()).data.user.globalRole, 'EMPLOYEE');

      // Promote a temporary clean Manager and deactivate them to verify deactivation also succeeds once reassigned
      const mgrCRes = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Clean Manager C',
          email: `mgr-c@${TEST_DOMAIN}`,
          globalRole: 'MANAGER',
          temporaryPassword: tempPwd,
        }),
      });
      assert.equal(mgrCRes.status, 201);
      const mgrCId = (await mgrCRes.json()).data.user._id;

      const deactOk = await fetch(`${BASE_URL}/employees/${mgrCId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: false }),
      });
      assert.equal(deactOk.status, 200);
      assert.equal((await deactOk.json()).data.user.isActive, false);
    });

    // ------------------------------------------------------------------------
    // Suite 9: Phase 1.1 — Joining Date & Employment Type Fields
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 9: Joining Date & Employment Type Validation ---');

    let customEmpId = '';
    await testCase('Employee creation and editing persist joiningDate and employmentType, preserving omitted values', async () => {
      const createRes = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Contract Staff',
          email: `contract-emp@${TEST_DOMAIN}`,
          globalRole: 'EMPLOYEE',
          temporaryPassword: tempPwd,
          joiningDate: '2025-03-15',
          employmentType: 'CONTRACT',
        }),
      });
      const createBody = await createRes.json();
      assert.equal(createRes.status, 201);
      assert.equal(createBody.data.employeeProfile.employmentType, 'CONTRACT');
      assert.ok(createBody.data.employeeProfile.joiningDate.startsWith('2025-03-15'));
      customEmpId = createBody.data.user._id;

      // Update only fullName -> joiningDate and employmentType must remain unchanged
      const patchNameRes = await fetch(`${BASE_URL}/employees/${customEmpId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Contract Staff Renamed' }),
      });
      const patchNameBody = await patchNameRes.json();
      assert.equal(patchNameRes.status, 200);
      assert.equal(patchNameBody.data.employeeProfile.employmentType, 'CONTRACT');
      assert.ok(patchNameBody.data.employeeProfile.joiningDate.startsWith('2025-03-15'));

      // Update joiningDate and employmentType
      const patchFieldsRes = await fetch(`${BASE_URL}/employees/${customEmpId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          joiningDate: '2026-01-10',
          employmentType: 'PART_TIME',
        }),
      });
      const patchFieldsBody = await patchFieldsRes.json();
      assert.equal(patchFieldsRes.status, 200);
      assert.equal(patchFieldsBody.data.employeeProfile.employmentType, 'PART_TIME');
      assert.ok(patchFieldsBody.data.employeeProfile.joiningDate.startsWith('2026-01-10'));
    });

    await testCase('Invalid employmentType and invalid joiningDate values are rejected (400 VALIDATION_ERROR)', async () => {
      const badTypeRes = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Bad Type',
          email: `bad-type@${TEST_DOMAIN}`,
          globalRole: 'EMPLOYEE',
          temporaryPassword: tempPwd,
          employmentType: 'FREELANCE',
        }),
      });
      assert.equal(badTypeRes.status, 400);
      assert.equal((await badTypeRes.json()).error?.code, 'VALIDATION_ERROR');

      const badDateCalendarRes = await fetch(`${BASE_URL}/employees/${customEmpId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ joiningDate: '2025-02-30' }),
      });
      assert.equal(badDateCalendarRes.status, 400);
      assert.equal((await badDateCalendarRes.json()).error?.code, 'VALIDATION_ERROR');

      const badDateFormatRes = await fetch(`${BASE_URL}/employees/${customEmpId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ joiningDate: 'not-a-date' }),
      });
      assert.equal(badDateFormatRes.status, 400);
    });

    // ------------------------------------------------------------------------
    // Suite 10: Phase 1.1 — Strict Zod Validation (Mass-Assignment Defense)
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 10: Strict Zod Schema Validation ---');

    await testCase('Unexpected properties rejected with 400 VALIDATION_ERROR on employee endpoints', async () => {
      const createInjectRes = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Inject Attempt',
          email: `inject1@${TEST_DOMAIN}`,
          globalRole: 'EMPLOYEE',
          temporaryPassword: tempPwd,
          mustChangePassword: false,
          passwordHash: 'fakehash',
        }),
      });
      assert.equal(createInjectRes.status, 400);
      assert.equal((await createInjectRes.json()).error?.code, 'VALIDATION_ERROR');

      const updateInjectRes = await fetch(`${BASE_URL}/employees/${customEmpId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Inject Update',
          _id: new mongoose.Types.ObjectId().toString(),
          department: 'Engineering',
        }),
      });
      assert.equal(updateInjectRes.status, 400);
      assert.equal((await updateInjectRes.json()).error?.code, 'VALIDATION_ERROR');

      const rmInjectRes = await fetch(`${BASE_URL}/employees/${customEmpId}/reporting-manager`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportingManagerId: mgrBId,
          globalRole: 'ADMIN',
        }),
      });
      assert.equal(rmInjectRes.status, 400);
      assert.equal((await rmInjectRes.json()).error?.code, 'VALIDATION_ERROR');
    });

    // ------------------------------------------------------------------------
    // Suite 11: Phase 1.1 — Employee Update Consistency & Rollback
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 11: Employee Update Consistency & Partial-Failure Rollback ---');

    await testCase('User update failure leaves User and EmployeeProfile unchanged', async () => {
      const beforeUser = await User.findById(customEmpId).lean();
      const beforeProfile = await EmployeeProfile.findOne({ userId: customEmpId }).lean();

      const originalUserFindOneAndUpdate = User.findOneAndUpdate;
      (User as any).findOneAndUpdate = async () => {
        throw new Error('Simulated User.findOneAndUpdate crash');
      };
      try {
        const res = await fetch(`${BASE_URL}/employees/${customEmpId}`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: 'Should Rollback Name',
            isActive: false,
            employmentType: 'INTERN',
          }),
        });
        assert.equal(res.status, 500);
      } finally {
        (User as any).findOneAndUpdate = originalUserFindOneAndUpdate;
      }

      const afterUser = await User.findById(customEmpId).lean();
      const afterProfile = await EmployeeProfile.findOne({ userId: customEmpId }).lean();
      assert.equal(afterUser?.fullName, beforeUser?.fullName);
      assert.equal(afterUser?.isActive, beforeUser?.isActive);
      assert.equal(afterProfile?.employmentType, beforeProfile?.employmentType);
      assert.equal(afterProfile?.employmentStatus, beforeProfile?.employmentStatus);
    });

    await testCase('EmployeeProfile save failure after User update rolls back User changes cleanly', async () => {
      const beforeUser = await User.findById(customEmpId).lean();
      const beforeProfile = await EmployeeProfile.findOne({ userId: customEmpId }).lean();

      const originalProfileSave = EmployeeProfile.prototype.save;
      EmployeeProfile.prototype.save = async function () {
        throw new Error('Simulated EmployeeProfile.save crash');
      };
      try {
        const res = await fetch(`${BASE_URL}/employees/${customEmpId}`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: 'Rolled Back Name',
            globalRole: 'HR_MANAGER',
            isActive: false,
            employmentType: 'INTERN',
          }),
        });
        assert.equal(res.status, 500);
      } finally {
        EmployeeProfile.prototype.save = originalProfileSave;
      }

      const afterUser = await User.findById(customEmpId).lean();
      const afterProfile = await EmployeeProfile.findOne({ userId: customEmpId }).lean();
      assert.equal(afterUser?.fullName, beforeUser?.fullName, 'User fullName must be rolled back');
      assert.equal(afterUser?.globalRole, beforeUser?.globalRole, 'User globalRole must be rolled back');
      assert.equal(afterUser?.isActive, beforeUser?.isActive, 'User isActive must be rolled back');
      assert.equal(afterProfile?.employmentStatus, beforeProfile?.employmentStatus);
      assert.equal(afterProfile?.employmentType, beforeProfile?.employmentType);
    });

    await testCase('HrAuditLog failure after User and EmployeeProfile saves rolls back both without clobbering unrelated fields', async () => {
      const beforeUser = await User.findById(customEmpId).lean();
      const beforeProfile = await EmployeeProfile.findOne({ userId: customEmpId }).lean();

      const originalAuditCreate = HrAuditLog.create.bind(HrAuditLog);
      (HrAuditLog as any).create = async () => {
        throw new Error('Simulated HrAuditLog.create crash');
      };
      try {
        const res = await fetch(`${BASE_URL}/employees/${customEmpId}`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: 'Audit Crash Name',
            isActive: false,
            employmentType: 'FULL_TIME',
          }),
        });
        assert.equal(res.status, 500);
      } finally {
        (HrAuditLog as any).create = originalAuditCreate;
      }

      const afterUser = await User.findById(customEmpId).lean();
      const afterProfile = await EmployeeProfile.findOne({ userId: customEmpId }).lean();
      assert.equal(afterUser?.fullName, beforeUser?.fullName);
      assert.equal(afterUser?.isActive, beforeUser?.isActive);
      assert.equal(afterProfile?.employmentStatus, beforeProfile?.employmentStatus);
      assert.equal(afterProfile?.employmentType, beforeProfile?.employmentType);
      assert.equal(afterProfile?.employeeCode, beforeProfile?.employeeCode);
    });

    // ------------------------------------------------------------------------
    // Suite 12: Phase 1.1 — Password-Change Rate Limiting
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 12: Password Change Rate Limiter ---');

    await testCase('Password change within limit succeeds and exceeding limit returns 429 without breaking other auth routes', async () => {
      const customEmpToken = signToken({
        userId: customEmpId,
        email: `contract-emp@${TEST_DOMAIN}`,
        globalRole: 'EMPLOYEE',
      });

      process.env.ENABLE_TEST_RATE_LIMIT = 'true';
      try {
        // 1 valid password change within limit succeeds
        const okRes = await fetch(`${BASE_URL}/auth/change-password`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${customEmpToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            currentPassword: tempPwd,
            newPassword: 'UpdatedCustomPass123!',
          }),
        });
        assert.equal(okRes.status, 200);

        // Exhaust remaining budget up to RATE_LIMIT_CHANGE_PASSWORD_MAX + 2
        let lastRes: globalThis.Response | null = null;
        for (let i = 0; i < env.RATE_LIMIT_CHANGE_PASSWORD_MAX + 1; i++) {
          lastRes = await fetch(`${BASE_URL}/auth/change-password`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${customEmpToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              currentPassword: 'WrongPassword123!',
              newPassword: 'AnotherPassword123!',
            }),
          });
        }
        assert.ok(lastRes !== null);
        assert.equal(lastRes!.status, 429, `Expected 429 RATE_LIMIT_EXCEEDED, got ${lastRes!.status}`);
        const rlBody = await lastRes!.json();
        assert.equal(rlBody.error?.code, 'RATE_LIMIT_EXCEEDED');
        assert.ok(rlBody.error.message.includes('Too many password change attempts'));

        // Verify /auth/login and /auth/me still work normally
        const loginRes = await fetch(`${BASE_URL}/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: `contract-emp@${TEST_DOMAIN}`,
            password: 'UpdatedCustomPass123!',
          }),
        });
        assert.equal(loginRes.status, 200);

        const meRes = await fetch(`${BASE_URL}/auth/me`, {
          headers: { Authorization: `Bearer ${customEmpToken}` },
        });
        assert.equal(meRes.status, 200);
      } finally {
        delete process.env.ENABLE_TEST_RATE_LIMIT;
      }
    });

    // ------------------------------------------------------------------------
    // Suite 13: Phase 1.2 — Manager Relationship Concurrency Fix Verification
    // ------------------------------------------------------------------------
    console.log('\n--- Suite 13: Manager Relationship Concurrency & Invariant Checks ---');

    const assertManagerRelationshipsInvariant = async (managerId: string) => {
      const mgr = await User.findById(managerId).lean();
      assert.ok(mgr !== null, 'Manager user must exist');
      const [directReports, managedProjects] = await Promise.all([
        EmployeeProfile.countDocuments({ reportingManagerId: mgr!._id }),
        Project.countDocuments({ primaryManagerId: mgr!._id }),
      ]);
      if (mgr!.globalRole !== 'MANAGER' || !mgr!.isActive) {
        assert.equal(
          directReports,
          0,
          `Invariant violated: non-MANAGER/inactive user ${managerId} has ${directReports} direct reports`
        );
        assert.equal(
          managedProjects,
          0,
          `Invariant violated: non-MANAGER/inactive user ${managerId} manages ${managedProjects} projects`
        );
      }
    };

    await testCase('Concurrent reporting-manager assignment vs Manager demotion cannot leave an invalid relationship', async () => {
      // Run multiple rounds firing both requests simultaneously in opposing order
      for (let round = 0; round < 5; round++) {
        const raceMgrRes = await fetch(`${BASE_URL}/employees`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: `Race Report Mgr ${round}`,
            email: `race-rm-mgr-${round}@${TEST_DOMAIN}`,
            globalRole: 'MANAGER',
            temporaryPassword: tempPwd,
          }),
        });
        assert.equal(raceMgrRes.status, 201);
        const raceMgrId = (await raceMgrRes.json()).data.user._id as string;

        const raceEmpRes = await fetch(`${BASE_URL}/employees`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: `Race Report Emp ${round}`,
            email: `race-rm-emp-${round}@${TEST_DOMAIN}`,
            globalRole: 'EMPLOYEE',
            temporaryPassword: tempPwd,
          }),
        });
        assert.equal(raceEmpRes.status, 201);
        const raceEmpId = (await raceEmpRes.json()).data.user._id as string;

        const assignReq = () =>
          fetch(`${BASE_URL}/employees/${raceEmpId}/reporting-manager`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ reportingManagerId: raceMgrId }),
          });
        const demoteReq = () =>
          fetch(`${BASE_URL}/employees/${raceMgrId}`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ globalRole: 'EMPLOYEE' }),
          });

        const [resA, resB] =
          round % 2 === 0
            ? await Promise.all([assignReq(), demoteReq()])
            : await Promise.all([demoteReq(), assignReq()]);

        assert.ok(
          !(resA.status === 200 && resB.status === 200),
          `Both concurrent reporting-manager assignment (${resA.status}) and demotion (${resB.status}) must never succeed together`
        );
        assert.ok(
          resA.status === 200 || resB.status === 200,
          `At least one operation should succeed cleanly (got ${resA.status}, ${resB.status})`
        );

        await assertManagerRelationshipsInvariant(raceMgrId);
      }
    });

    await testCase('Concurrent employee creation with reportingManagerId vs Manager deactivation preserves invariants', async () => {
      for (let round = 0; round < 3; round++) {
        const mgrRes = await fetch(`${BASE_URL}/employees`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: `Race Create Mgr ${round}`,
            email: `race-create-mgr-${round}@${TEST_DOMAIN}`,
            globalRole: 'MANAGER',
            temporaryPassword: tempPwd,
          }),
        });
        assert.equal(mgrRes.status, 201);
        const raceMgrId = (await mgrRes.json()).data.user._id as string;

        const createWithMgrReq = () =>
          fetch(`${BASE_URL}/employees`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fullName: `Race Created Direct Report ${round}`,
              email: `race-create-emp-${round}@${TEST_DOMAIN}`,
              globalRole: 'EMPLOYEE',
              temporaryPassword: tempPwd,
              reportingManagerId: raceMgrId,
            }),
          });
        const deactivateMgrReq = () =>
          fetch(`${BASE_URL}/employees/${raceMgrId}`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ isActive: false }),
          });

        const [res1, res2] =
          round % 2 === 0
            ? await Promise.all([createWithMgrReq(), deactivateMgrReq()])
            : await Promise.all([deactivateMgrReq(), createWithMgrReq()]);

        assert.ok(
          !(res1.status < 300 && res2.status < 300),
          `Both createEmployee-with-manager and manager deactivation must never both succeed (${res1.status}, ${res2.status})`
        );

        await assertManagerRelationshipsInvariant(raceMgrId);
      }
    });

    await testCase('Concurrent Primary Project Manager assignment (createProject & replacePrimaryManager) vs Manager demotion cannot leave an invalid relationship', async () => {
      // Create a baseline project managed by a clean donor manager for replacePrimaryManager races
      const donorRes = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Donor PM',
          email: `donor-pm@${TEST_DOMAIN}`,
          globalRole: 'MANAGER',
          temporaryPassword: tempPwd,
        }),
      });
      assert.equal(donorRes.status, 201);
      const donorId = (await donorRes.json()).data.user._id as string;

      // Part A: createProject vs demote Manager
      for (let round = 0; round < 4; round++) {
        const pmRes = await fetch(`${BASE_URL}/employees`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: `Race PM Create ${round}`,
            email: `race-pm-create-${round}@${TEST_DOMAIN}`,
            globalRole: 'MANAGER',
            temporaryPassword: tempPwd,
          }),
        });
        assert.equal(pmRes.status, 201);
        const pmId = (await pmRes.json()).data.user._id as string;

        const createProjReq = () =>
          fetch(`${BASE_URL}/projects`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: `Race Create Proj ${round}`,
              key: `P1HRC${round}`,
              primaryManagerId: pmId,
            }),
          });
        const demoteReq = () =>
          fetch(`${BASE_URL}/employees/${pmId}`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ globalRole: 'EMPLOYEE' }),
          });

        const [res1, res2] =
          round % 2 === 0
            ? await Promise.all([createProjReq(), demoteReq()])
            : await Promise.all([demoteReq(), createProjReq()]);

        assert.ok(
          !(res1.status < 300 && res2.status < 300),
          `Both createProject and Manager demotion must never both succeed (${res1.status}, ${res2.status})`
        );

        await assertManagerRelationshipsInvariant(pmId);
      }

      // Part B: replacePrimaryManager vs deactivate incoming Manager
      for (let round = 0; round < 4; round++) {
        const projRes = await fetch(`${BASE_URL}/projects`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: `Race Replace Proj ${round}`,
            key: `P1HRR${round}`,
            primaryManagerId: donorId,
          }),
        });
        assert.equal(projRes.status, 201);
        const projId = (await projRes.json()).data.project._id as string;

        const targetMgrRes = await fetch(`${BASE_URL}/employees`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: `Race PM Target ${round}`,
            email: `race-pm-target-${round}@${TEST_DOMAIN}`,
            globalRole: 'MANAGER',
            temporaryPassword: tempPwd,
          }),
        });
        assert.equal(targetMgrRes.status, 201);
        const targetMgrId = (await targetMgrRes.json()).data.user._id as string;

        const replaceReq = () =>
          fetch(`${BASE_URL}/projects/${projId}/primary-manager`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ primaryManagerId: targetMgrId }),
          });
        const deactivateReq = () =>
          fetch(`${BASE_URL}/employees/${targetMgrId}`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ isActive: false }),
          });

        const [res1, res2] =
          round % 2 === 0
            ? await Promise.all([replaceReq(), deactivateReq()])
            : await Promise.all([deactivateReq(), replaceReq()]);

        assert.ok(
          !(res1.status === 200 && res2.status === 200),
          `Both replacePrimaryManager and deactivation must never both succeed (${res1.status}, ${res2.status})`
        );

        await assertManagerRelationshipsInvariant(targetMgrId);
      }
    });

    await testCase('Concurrent managerAssignmentVersion guard rejects stale-version User mutations with 409 CONFLICT', async () => {
      const guardMgrRes = await fetch(`${BASE_URL}/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Guard Version Manager',
          email: `guard-ver-mgr@${TEST_DOMAIN}`,
          globalRole: 'MANAGER',
          temporaryPassword: tempPwd,
        }),
      });
      assert.equal(guardMgrRes.status, 201);
      const guardMgrId = (await guardMgrRes.json()).data.user._id as string;

      // Simulate external process bumping managerAssignmentVersion mid-flight before conditional User write
      const originalFindOneAndUpdate = User.findOneAndUpdate;
      let simulatedConflict = false;
      (User as any).findOneAndUpdate = async function (filter: any, update: any, options: any) {
        if (!simulatedConflict && filter?._id?.toString() === guardMgrId && filter?.globalRole === 'MANAGER') {
          simulatedConflict = true;
          return null;
        }
        return (originalFindOneAndUpdate as any).call(this, filter, update, options);
      };

      try {
        const conflictRes = await fetch(`${BASE_URL}/employees/${guardMgrId}`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ globalRole: 'EMPLOYEE' }),
        });
        assert.equal(conflictRes.status, 409);
        assert.equal((await conflictRes.json()).error?.code, 'CONFLICT');

        const unchanged = await User.findById(guardMgrId).lean();
        assert.equal(unchanged?.globalRole, 'MANAGER');
        assert.equal(unchanged?.isActive, true);
      } finally {
        (User as any).findOneAndUpdate = originalFindOneAndUpdate;
      }
    });

    console.log('\n================================================================');
    console.log(`Summary: ${passed} Passed, ${failed} Failed`);
    console.log('================================================================\n');

    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    for (const s of activeSockets) {
      if (s.connected) s.disconnect();
    }
    await cleanup();
    const ioInstance = getIO();
    if (ioInstance) ioInstance.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await disconnectDatabase().catch(() => {});
  }
}

runTests().catch((err) => {
  console.error('❌ Test suite crashed:', err);
  process.exit(1);
});
