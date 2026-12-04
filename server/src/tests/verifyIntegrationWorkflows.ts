process.env.NODE_ENV = 'test';

import assert from 'node:assert/strict';
import http from 'node:http';
import { io as ioClient, Socket as ClientSocket } from 'socket.io-client';
import app from '../app';
import {
  connectTestDatabase,
  disconnectDatabase,
  assertTestDatabaseConnection,
} from '../config/database';
import { initSocketServer, getIO } from '../sockets';
import { signToken } from '../utils/jwt';
import bcrypt from 'bcryptjs';

import { User } from '../models/User';
import { EmployeeProfile } from '../models/EmployeeProfile';
import { HrAuditLog } from '../models/HrAuditLog';
import { Attendance } from '../models/Attendance';
import { AttendanceCorrectionRequest } from '../models/AttendanceCorrectionRequest';
import { AttendanceSettings } from '../models/AttendanceSettings';
import { CompanyHoliday } from '../models/CompanyHoliday';
import { LeaveRequest } from '../models/LeaveRequest';
import { Project } from '../models/Project';
import { ProjectMembership } from '../models/ProjectMembership';
import { Task } from '../models/Task';
import { TaskComment } from '../models/TaskComment';
import { ProjectInvitation } from '../models/ProjectInvitation';
import { Conversation } from '../models/Conversation';
import { Message } from '../models/Message';
import { Notification } from '../models/Notification';
import { ActivityLog } from '../models/ActivityLog';
import {
  getLocalDateString,
  getLocalDayOfWeek,
  localDateTimeToUtcDate,
} from '../utils/attendanceTime';
import { runAutoAbsentMarking } from '../services/attendanceService';

const TEST_PORT = 5093;
const BASE_URL = `http://localhost:${TEST_PORT}`;

const addDaysStr = (dateStr: string, offset: number): string => {
  const [y, m, d] = dateStr.split('-').map((v) => Number.parseInt(v, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + offset));
  return `${String(dt.getUTCFullYear()).padStart(4, '0')}-${String(
    dt.getUTCMonth() + 1
  ).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
};

let testsRun = 0;
let testsPassed = 0;
let testsFailed = 0;

async function testCase(name: string, category: string, fn: () => Promise<void>) {
  testsRun++;
  try {
    await fn();
    testsPassed++;
    console.log(`  ✔ [PASS] [${category}] ${name}`);
  } catch (err: any) {
    testsFailed++;
    console.error(`  ✘ [FAIL] [${category}] ${name}`);
    console.error(`     Error: ${err.message}`);
  }
}

async function cleanupIntegrationTestData() {
  assertTestDatabaseConnection();

  const testUsers = await User.find({ email: { $regex: /@integ-test\.com$/i } });
  const testUserIds = testUsers.map((u) => u._id);

  const testProjects = await Project.find({
    name: { $regex: /^Integ Test/ },
  });
  const testProjectIds = testProjects.map((p) => p._id);

  if (testUserIds.length > 0 || testProjectIds.length > 0) {
    await TaskComment.deleteMany({
      $or: [{ authorId: { $in: testUserIds } }, { projectId: { $in: testProjectIds } }],
    });
    await Task.deleteMany({
      $or: [{ projectId: { $in: testProjectIds } }, { assigneeId: { $in: testUserIds } }],
    });
    await ProjectMembership.deleteMany({
      $or: [{ projectId: { $in: testProjectIds } }, { userId: { $in: testUserIds } }],
    });
    await ProjectInvitation.deleteMany({
      $or: [{ projectId: { $in: testProjectIds } }, { invitedBy: { $in: testUserIds } }],
    });
    await Message.deleteMany({
      senderId: { $in: testUserIds },
    });
    await Conversation.deleteMany({
      $or: [{ projectId: { $in: testProjectIds } }, { participants: { $in: testUserIds } }],
    });
    await Notification.deleteMany({
      recipientId: { $in: testUserIds },
    });
    await ActivityLog.deleteMany({
      $or: [{ projectId: { $in: testProjectIds } }, { actorId: { $in: testUserIds } }],
    });
    await LeaveRequest.deleteMany({ employeeId: { $in: testUserIds } });
    await AttendanceCorrectionRequest.deleteMany({ employeeId: { $in: testUserIds } });
    await Attendance.deleteMany({ employeeId: { $in: testUserIds } });
    await EmployeeProfile.deleteMany({ userId: { $in: testUserIds } });
    await HrAuditLog.deleteMany({
      $or: [{ actorId: { $in: testUserIds } }, { targetUserId: { $in: testUserIds } }],
    });
    await Project.deleteMany({ _id: { $in: testProjectIds } });
    await User.deleteMany({ _id: { $in: testUserIds } });
  }
  await CompanyHoliday.deleteMany({ name: { $regex: /^Integ Test/ } });
  await AttendanceSettings.deleteMany({});
}

async function runIntegrationWorkflowTests() {
  console.log('================================================================');
  console.log('WorkSpace Phase 9.5 — End-to-End Cross-Module Integration Tests');
  console.log('================================================================\n');

  // 1. Establish isolated test database connection with Phase 9.1 safety guard
  await connectTestDatabase();
  assertTestDatabaseConnection();

  // 2. Initial scoped cleanup
  await cleanupIntegrationTestData();

  // 3. Start test HTTP server + Socket.IO
  const server = http.createServer(app);
  initSocketServer(server);
  await new Promise<void>((resolve) => server.listen(TEST_PORT, () => resolve()));
  console.log(`Test HTTP + Socket.IO server listening on ${BASE_URL}\n`);

  // Shared workflow state variables
  let adminUser: any;
  let pmUser: any;
  let empUser: any;
  let adminToken = '';
  let pmToken = '';
  let empToken = '';
  let createdProjectId = '';
  let invitationToken = '';
  let createdTaskId = '';
  let groupConversationId = '';
  let adminPmConversationId = '';

  try {
    assertTestDatabaseConnection();

    // --------------------------------------------------------------------------
    // Initial Setup: Seed Core Admin and PM Accounts
    // --------------------------------------------------------------------------
    const passwordHash = await bcrypt.hash('IntegPass123!', 4);

    adminUser = await User.create({
      email: 'admin@integ-test.com',
      passwordHash,
      fullName: 'Workflow Admin',
      globalRole: 'ADMIN',
      isActive: true,
    });

    pmUser = await User.create({
      email: 'pm@integ-test.com',
      passwordHash,
      fullName: 'Workflow Primary PM',
      globalRole: 'MANAGER',
      isActive: true,
    });

    adminToken = signToken({
      userId: adminUser._id.toString(),
      email: adminUser.email,
      globalRole: adminUser.globalRole,
    });
    pmToken = signToken({
      userId: pmUser._id.toString(),
      email: pmUser.email,
      globalRole: pmUser.globalRole,
    });

    // --------------------------------------------------------------------------
    // Step 1: Admin Creates Project and Assigns Primary PM
    // --------------------------------------------------------------------------
    await testCase(
      'Step 1: Admin creates project and designates Primary PM (POST /api/v1/projects)',
      'INTEGRATION_STEP_1',
      async () => {
        const res = await fetch(`${BASE_URL}/api/v1/projects`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            name: 'Integ Test Workflow Project',
            key: 'INTG',
            description: 'End-to-end integration workflow project',
            primaryManagerId: pmUser._id.toString(),
          }),
        });
        const body = await res.json();
        assert.equal(res.status, 201);
        createdProjectId = body.data?.project?._id;
        assert.ok(createdProjectId);

        // Verify primary manager membership established
        const pmMembership = await ProjectMembership.findOne({
          projectId: createdProjectId,
          userId: pmUser._id,
          status: 'ACTIVE',
        });
        assert.ok(pmMembership, 'Primary PM must have active membership');
      }
    );

    // --------------------------------------------------------------------------
    // Step 2: PM Generates Invitation for Employee
    // --------------------------------------------------------------------------
    await testCase(
      'Step 2: PM invites employee to project (POST /api/v1/invitations)',
      'INTEGRATION_STEP_2',
      async () => {
        const res = await fetch(`${BASE_URL}/api/v1/invitations`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${pmToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            projectId: createdProjectId,
            maxUses: 1,
            expiresInDays: 7,
          }),
        });
        const body = await res.json();
        assert.equal(res.status, 201);
        invitationToken = body.data?.token;
        assert.ok(invitationToken, 'Invitation raw token must be returned');
      }
    );

    // --------------------------------------------------------------------------
    // Step 3: Admin Provisions Employee, Employee Changes Password & Accepts Invite
    // --------------------------------------------------------------------------
    await testCase(
      'Step 3: Provisioned employee logs in, changes password, and accepts invitation (POST /api/v1/invitations/accept)',
      'INTEGRATION_STEP_3',
      async () => {
        // Admin provisions employee account with temporary password
        const provisionRes = await fetch(`${BASE_URL}/api/v1/employees`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email: 'employee@integ-test.com',
            temporaryPassword: 'TempPassword123!',
            fullName: 'Workflow Employee',
            globalRole: 'EMPLOYEE',
          }),
        });
        assert.equal(provisionRes.status, 201);

        // Employee logs in with temporary password
        const loginRes = await fetch(`${BASE_URL}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'employee@integ-test.com',
            password: 'TempPassword123!',
          }),
        });
        const loginBody = await loginRes.json();
        assert.equal(loginRes.status, 200);
        empToken = loginBody.data?.token;
        empUser = loginBody.data?.user;
        assert.equal(empUser.mustChangePassword, true);

        // Employee completes mandatory password change before accepting invitation
        const changePwdRes = await fetch(`${BASE_URL}/api/v1/auth/change-password`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${empToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            currentPassword: 'TempPassword123!',
            newPassword: 'EmployeePassword123!',
          }),
        });
        assert.equal(changePwdRes.status, 200);

        // Accept invitation
        const acceptRes = await fetch(`${BASE_URL}/api/v1/invitations/accept`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${empToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ token: invitationToken }),
        });
        assert.equal(acceptRes.status, 200);

        // Verify ProjectMembership created
        const empMembership = await ProjectMembership.findOne({
          projectId: createdProjectId,
          userId: empUser._id,
          status: 'ACTIVE',
        });
        assert.ok(empMembership, 'Employee must now have active project membership');
      }
    );

    // --------------------------------------------------------------------------
    // Step 4: Employee Accesses Project Details and Resources
    // --------------------------------------------------------------------------
    await testCase(
      'Step 4: Employee accesses project and task board (GET /api/v1/projects/:id)',
      'INTEGRATION_STEP_4',
      async () => {
        const projRes = await fetch(`${BASE_URL}/api/v1/projects/${createdProjectId}`, {
          headers: { Authorization: `Bearer ${empToken}` },
        });
        assert.equal(projRes.status, 200);

        const taskRes = await fetch(`${BASE_URL}/api/v1/projects/${createdProjectId}/tasks`, {
          headers: { Authorization: `Bearer ${empToken}` },
        });
        assert.equal(taskRes.status, 200);
      }
    );

    // --------------------------------------------------------------------------
    // Step 5: PM Creates Task Assigned to Employee
    // --------------------------------------------------------------------------
    await testCase(
      'Step 5: PM creates task assigned to Employee; Employee receives notification',
      'INTEGRATION_STEP_5',
      async () => {
        const res = await fetch(`${BASE_URL}/api/v1/projects/${createdProjectId}/tasks`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${pmToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            title: 'Integration Sprint Task',
            description: 'Task assigned to newly joined employee',
            status: 'TODO',
            priority: 'HIGH',
            assigneeId: empUser._id,
          }),
        });
        const body = await res.json();
        assert.equal(res.status, 201);
        createdTaskId = body.data?._id;
        assert.ok(createdTaskId);

        // Verify TASK_ASSIGNED notification created for employee
        const notif = await Notification.findOne({
          recipientId: empUser._id,
          type: 'TASK_ASSIGNED',
        });
        assert.ok(notif, 'Employee must receive TASK_ASSIGNED notification');
      }
    );

    // --------------------------------------------------------------------------
    // Step 6: Employee Moves Task Status to IN_PROGRESS
    // --------------------------------------------------------------------------
    await testCase(
      'Step 6: Employee moves task status; PM receives TASK_STATUS_CHANGED notification',
      'INTEGRATION_STEP_6',
      async () => {
        const res = await fetch(`${BASE_URL}/api/v1/tasks/${createdTaskId}/status`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${empToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            status: 'IN_PROGRESS',
            version: 0,
          }),
        });
        const body = await res.json();
        assert.equal(res.status, 200);
        assert.equal(body.data?.status, 'IN_PROGRESS');

        // Verify PM received TASK_STATUS_CHANGED notification
        const pmNotif = await Notification.findOne({
          recipientId: pmUser._id,
          type: 'TASK_STATUS_CHANGED',
        });
        assert.ok(pmNotif, 'PM must receive TASK_STATUS_CHANGED notification');
      }
    );

    // --------------------------------------------------------------------------
    // Step 7: Real-Time Board Event Delivered to Socket
    // --------------------------------------------------------------------------
    await testCase(
      'Step 7: Real-time board event delivered to connected project socket',
      'INTEGRATION_STEP_7',
      async () => {
        const pmSocket: ClientSocket = ioClient(BASE_URL, {
          auth: { token: pmToken },
          transports: ['websocket'],
          reconnection: false,
        });

        await new Promise<void>((resolve, reject) => {
          pmSocket.on('connect', () => {
            pmSocket.emit('join:project', { projectId: createdProjectId }, () => resolve());
          });
          setTimeout(() => reject(new Error('Timeout connecting PM socket')), 3000);
        });

        let eventReceived = false;
        pmSocket.on('task:moved', (data) => {
          if (data?._id === createdTaskId) {
            eventReceived = true;
          }
        });

        // Move task status again
        const moveRes = await fetch(`${BASE_URL}/api/v1/tasks/${createdTaskId}/status`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${empToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            status: 'TESTING',
            version: 1,
          }),
        });
        assert.equal(moveRes.status, 200);

        // Wait for socket event delivery
        await new Promise((r) => setTimeout(r, 200));
        pmSocket.disconnect();
        assert.equal(eventReceived, true, 'PM socket must receive task:moved board event');
      }
    );

    // --------------------------------------------------------------------------
    // Step 8: Task Comment Persisted with Activity Log
    // --------------------------------------------------------------------------
    await testCase(
      'Step 8: Task comment persisted and COMMENT_ADDED activity log recorded',
      'INTEGRATION_STEP_8',
      async () => {
        const commentRes = await fetch(`${BASE_URL}/api/v1/tasks/${createdTaskId}/comments`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${empToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            content: 'Ready for code review and testing.',
          }),
        });
        assert.equal(commentRes.status, 201);

        // Verify ActivityLog recorded
        const log = await ActivityLog.findOne({
          projectId: createdProjectId,
          action: 'COMMENT_ADDED',
          actorId: empUser._id,
        });
        assert.ok(log, 'COMMENT_ADDED activity log must be persisted');
      }
    );

    // --------------------------------------------------------------------------
    // Step 9: Group Chat Message Exchange
    // --------------------------------------------------------------------------
    await testCase(
      'Step 9: Project group conversation message exchange and retrieval',
      'INTEGRATION_STEP_9',
      async () => {
        // Fetch project conversation
        const convRes = await fetch(
          `${BASE_URL}/api/v1/conversations/project/${createdProjectId}`,
          {
            headers: { Authorization: `Bearer ${empToken}` },
          }
        );
        const convBody = await convRes.json();
        assert.equal(convRes.status, 200);
        groupConversationId = convBody.data?._id;

        // Employee posts message
        const msgRes = await fetch(
          `${BASE_URL}/api/v1/conversations/${groupConversationId}/messages`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${empToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ content: 'Hello team, happy to collaborate!' }),
          }
        );
        assert.equal(msgRes.status, 201);

        // PM reads message history
        const listRes = await fetch(
          `${BASE_URL}/api/v1/conversations/${groupConversationId}/messages`,
          {
            headers: { Authorization: `Bearer ${pmToken}` },
          }
        );
        const listBody = await listRes.json();
        assert.equal(listRes.status, 200);
        assert.ok(listBody.data.some((m: any) => m.content.includes('happy to collaborate!')));
      }
    );

    // --------------------------------------------------------------------------
    // Step 10: Private Admin-PM Direct Message Conversation
    // --------------------------------------------------------------------------
    await testCase(
      'Step 10: Admin and PM communicate via private Admin-PM DM',
      'INTEGRATION_STEP_10',
      async () => {
        // Admin initializes DM with PM
        const dmRes = await fetch(
          `${BASE_URL}/api/v1/conversations/admin-pm/${pmUser._id}`,
          {
            headers: { Authorization: `Bearer ${adminToken}` },
          }
        );
        const dmBody = await dmRes.json();
        assert.equal(dmRes.status, 200);
        adminPmConversationId = dmBody.data?._id;

        // Admin sends message
        const sendRes = await fetch(
          `${BASE_URL}/api/v1/conversations/${adminPmConversationId}/messages`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${adminToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ content: 'Confidential project check-in from Admin.' }),
          }
        );
        assert.equal(sendRes.status, 201);

        // Employee attempts to access this private DM (must be 403)
        const snoopRes = await fetch(
          `${BASE_URL}/api/v1/conversations/${adminPmConversationId}/messages`,
          {
            headers: { Authorization: `Bearer ${empToken}` },
          }
        );
        assert.equal(snoopRes.status, 403);
      }
    );

    // --------------------------------------------------------------------------
    // Step 11: Member Removal and Socket Eviction
    // --------------------------------------------------------------------------
    await testCase(
      'Step 11: PM removes Employee; ProjectMembership revoked and user evicted from conversation',
      'INTEGRATION_STEP_11',
      async () => {
        const removeRes = await fetch(
          `${BASE_URL}/api/v1/projects/${createdProjectId}/members/${empUser._id}`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${pmToken}` },
          }
        );
        assert.equal(removeRes.status, 200);

        // Verify membership revoked
        const m = await ProjectMembership.findOne({
          projectId: createdProjectId,
          userId: empUser._id,
        });
        assert.equal(m?.status, 'REVOKED');

        // Verify user pulled from group conversation participants
        const conv = await Conversation.findById(groupConversationId);
        const isParticipant = conv?.participants.some((p) => p.equals(empUser._id));
        assert.equal(isParticipant, false, 'Removed user must not remain in participants');
      }
    );

    // --------------------------------------------------------------------------
    // Step 12: Post-Removal Unauthorized Operations Rejected
    // --------------------------------------------------------------------------
    await testCase(
      'Step 12: Removed employee receives 403/404 on tasks, comments, and conversation messages',
      'INTEGRATION_STEP_12',
      async () => {
        // Attempt to view tasks (private project -> 404, public project -> 403)
        const taskRes = await fetch(`${BASE_URL}/api/v1/projects/${createdProjectId}/tasks`, {
          headers: { Authorization: `Bearer ${empToken}` },
        });
        assert.ok([403, 404].includes(taskRes.status));

        // Attempt to post comment
        const commentRes = await fetch(`${BASE_URL}/api/v1/tasks/${createdTaskId}/comments`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${empToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ content: 'Post-removal comment attempt' }),
        });
        assert.ok([403, 404].includes(commentRes.status));

        // Attempt to post message to conversation
        const msgRes = await fetch(
          `${BASE_URL}/api/v1/conversations/${groupConversationId}/messages`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${empToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ content: 'Post-removal message attempt' }),
          }
        );
        assert.ok([403, 404].includes(msgRes.status));
      }
    );

    // --------------------------------------------------------------------------
    // HRMS & CROSS-MODULE INTEGRATION WORKFLOWS (Steps 13–18)
    // --------------------------------------------------------------------------
    let hrToken = '';
    let hrUserId = '';
    let pm2Token = '';
    let pm2UserId = '';
    let emp2Token = '';
    let emp2UserId = '';
    let emp3Token = '';
    let emp3UserId = '';
    const todayDate = getLocalDateString(new Date(), 'Asia/Kolkata');
    const todayDow = getLocalDayOfWeek(todayDate);

    // --------------------------------------------------------------------------
    // Step 13: HR Lifecycle, Mandatory Password Change Gate, Directory & RM Assign
    // --------------------------------------------------------------------------
    await testCase(
      'Step 13: HR provisioning, mandatory password-change enforcement, directory isolation & RM assignment',
      'INTEGRATION_STEP_13',
      async () => {
        // Admin creates HR_MANAGER
        const createHrRes = await fetch(`${BASE_URL}/api/v1/employees`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email: 'hr@integ-test.com',
            temporaryPassword: 'TempPassword123!',
            fullName: 'Workflow HR Manager',
            globalRole: 'HR_MANAGER',
          }),
        });
        assert.equal(createHrRes.status, 201);
        const createHrBody = await createHrRes.json();
        hrUserId = createHrBody.data?.user?._id;
        assert.ok(hrUserId);

        // HR logs in with mustChangePassword=true
        const hrLoginRes = await fetch(`${BASE_URL}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'hr@integ-test.com', password: 'TempPassword123!' }),
        });
        assert.equal(hrLoginRes.status, 200);
        const hrLoginBody = await hrLoginRes.json();
        hrToken = hrLoginBody.data?.token;
        assert.equal(hrLoginBody.data?.user?.mustChangePassword, true);

        // Protected HRMS routes must reject before password change
        for (const blockedPath of ['/api/v1/employees', '/api/v1/attendance/me/today', '/api/v1/leave/me']) {
          const blockedRes = await fetch(`${BASE_URL}${blockedPath}`, {
            headers: { Authorization: `Bearer ${hrToken}` },
          });
          assert.equal(blockedRes.status, 403, `${blockedPath} must block mustChangePassword users`);
        }

        // Complete password change
        const hrPwdRes = await fetch(`${BASE_URL}/api/v1/auth/change-password`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${hrToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            currentPassword: 'TempPassword123!',
            newPassword: 'HrStrongPassword123!',
          }),
        });
        assert.equal(hrPwdRes.status, 200);

        // HR creates pm2 (MANAGER) and emp2 (EMPLOYEE) with pmUser as Reporting Manager
        const pm2Res = await fetch(`${BASE_URL}/api/v1/employees`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${hrToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email: 'pm2@integ-test.com',
            temporaryPassword: 'TempPassword123!',
            fullName: 'Workflow Second Manager',
            globalRole: 'MANAGER',
          }),
        });
        assert.equal(pm2Res.status, 201);
        pm2UserId = (await pm2Res.json()).data?.user?._id;

        const emp2Res = await fetch(`${BASE_URL}/api/v1/employees`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${hrToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email: 'emp2@integ-test.com',
            temporaryPassword: 'TempPassword123!',
            fullName: 'Workflow Second Employee',
            globalRole: 'EMPLOYEE',
            reportingManagerId: pmUser._id.toString(),
          }),
        });
        assert.equal(emp2Res.status, 201);
        emp2UserId = (await emp2Res.json()).data?.user?._id;

        // HR assigns pmUser as Reporting Manager to empUser
        const assignRmRes = await fetch(
          `${BASE_URL}/api/v1/employees/${empUser._id}/reporting-manager`,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${hrToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ reportingManagerId: pmUser._id.toString() }),
          }
        );
        assert.equal(assignRmRes.status, 200);

        // Employee cannot list directory (403); PM sees both empUser & emp2User in /my-team
        const empDirBlocked = await fetch(`${BASE_URL}/api/v1/employees`, {
          headers: { Authorization: `Bearer ${empToken}` },
        });
        assert.equal(empDirBlocked.status, 403);

        const myTeamRes = await fetch(`${BASE_URL}/api/v1/employees/my-team`, {
          headers: { Authorization: `Bearer ${pmToken}` },
        });
        assert.equal(myTeamRes.status, 200);
        const myTeamBody = await myTeamRes.json();
        const teamIds = (myTeamBody.data?.team || []).map((t: any) => t.user?._id);
        assert.ok(teamIds.includes(empUser._id.toString()), 'empUser must appear in pmUser my-team');
        assert.ok(teamIds.includes(emp2UserId), 'emp2User must appear in pmUser my-team');
      }
    );

    // --------------------------------------------------------------------------
    // Step 14: Self-Service Profile Update & Kanban Concurrent OCC Conflict
    // --------------------------------------------------------------------------
    await testCase(
      'Step 14: Self-service profile update propagates cleanly and stale task OCC returns 409',
      'INTEGRATION_STEP_14',
      async () => {
        // Login & change password for pm2 and emp2
        for (const acc of [
          { email: 'pm2@integ-test.com', pass: 'Pm2StrongPass123!', assign: 'pm2' },
          { email: 'emp2@integ-test.com', pass: 'Emp2StrongPass123!', assign: 'emp2' },
        ]) {
          const lRes = await fetch(`${BASE_URL}/api/v1/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: acc.email, password: 'TempPassword123!' }),
          });
          assert.equal(lRes.status, 200);
          const tok = (await lRes.json()).data?.token as string;
          const cpRes = await fetch(`${BASE_URL}/api/v1/auth/change-password`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${tok}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ currentPassword: 'TempPassword123!', newPassword: acc.pass }),
          });
          assert.equal(cpRes.status, 200);
          if (acc.assign === 'pm2') pm2Token = tok;
          else emp2Token = tok;
        }

        // emp2 updates own profile
        const selfUpdateRes = await fetch(`${BASE_URL}/api/v1/employees/me`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${emp2Token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ fullName: 'Workflow Employee Two Updated' }),
        });
        assert.equal(selfUpdateRes.status, 200);

        const hrReadEmp2 = await fetch(`${BASE_URL}/api/v1/employees/${emp2UserId}`, {
          headers: { Authorization: `Bearer ${hrToken}` },
        });
        assert.equal(hrReadEmp2.status, 200);
        assert.equal(
          (await hrReadEmp2.json()).data?.user?.fullName,
          'Workflow Employee Two Updated'
        );

        // Stale OCC version conflict check on existing task (currently version 2)
        const occRes = await fetch(`${BASE_URL}/api/v1/tasks/${createdTaskId}/status`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${pmToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ status: 'DONE', version: 0 }),
        });
        assert.equal(occRes.status, 409);
      }
    );

    // --------------------------------------------------------------------------
    // Step 15: Attendance Check-In/Out, Correction Request Approval & CSV Export
    // --------------------------------------------------------------------------
    await testCase(
      'Step 15: Attendance check-in/out, correction approval by HR, and CSV report export',
      'INTEGRATION_STEP_15',
      async () => {
        const workingDaysWithToday = Array.from(new Set([1, 2, 3, 4, 5, todayDow]));
        const settingsRes = await fetch(`${BASE_URL}/api/v1/attendance/settings`, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${hrToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            timezone: 'Asia/Kolkata',
            officeStartTime: '09:30',
            officeEndTime: '18:30',
            workingDays: workingDaysWithToday,
          }),
        });
        assert.equal(settingsRes.status, 200);

        // empUser checks in and checks out
        const inRes = await fetch(`${BASE_URL}/api/v1/attendance/check-in`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${empToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({}),
        });
        assert.equal(inRes.status, 201);

        const outRes = await fetch(`${BASE_URL}/api/v1/attendance/check-out`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${empToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({}),
        });
        assert.equal(outRes.status, 200);

        // emp2User checks in and requests MISSING_CHECK_OUT correction -> HR approves
        const in2Res = await fetch(`${BASE_URL}/api/v1/attendance/check-in`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${emp2Token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({}),
        });
        assert.equal(in2Res.status, 201);

        const corrRes = await fetch(`${BASE_URL}/api/v1/attendance/corrections`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${emp2Token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            attendanceDate: todayDate,
            requestType: 'WRONG_TIMESTAMPS',
            requestedCheckInTime: '09:30',
            requestedCheckOutTime: '18:30',
            reason: 'Forgot to punch out at end of shift during testing.',
          }),
        });
        assert.equal(corrRes.status, 201);
        const corrId = (await corrRes.json()).data?.correctionRequest?._id;
        assert.ok(corrId);

        const reviewRes = await fetch(`${BASE_URL}/api/v1/attendance/corrections/${corrId}/review`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${hrToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ decision: 'APPROVED', reviewRemarks: 'Verified shift logs.' }),
        });
        assert.equal(reviewRes.status, 200);

        // Export CSV report for current month
        const monthStr = todayDate.slice(0, 7);
        const exportRes = await fetch(
          `${BASE_URL}/api/v1/attendance/reports/export?month=${monthStr}`,
          {
            headers: { Authorization: `Bearer ${hrToken}` },
          }
        );
        assert.equal(exportRes.status, 200);
        const csvText = await exportRes.text();
        assert.ok(csvText.includes('employee@integ-test.com'), 'CSV export must contain employee record');
      }
    );

    // --------------------------------------------------------------------------
    // Step 16: Leave Eligibility with Holidays & Approved Leave Auto-Absent Integration
    // --------------------------------------------------------------------------
    await testCase(
      'Step 16: Leave excludes holiday in eligibleDates, RM approves, and auto-absent skips approved leave',
      'INTEGRATION_STEP_16',
      async () => {
        // Create emp3 reporting to pmUser so emp3 has no attendance today yet
        const emp3Res = await fetch(`${BASE_URL}/api/v1/employees`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${hrToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email: 'emp3@integ-test.com',
            temporaryPassword: 'TempPassword123!',
            fullName: 'Workflow Third Employee',
            globalRole: 'EMPLOYEE',
            reportingManagerId: pmUser._id.toString(),
          }),
        });
        assert.equal(emp3Res.status, 201);
        emp3UserId = (await emp3Res.json()).data?.user?._id;

        const l3Res = await fetch(`${BASE_URL}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'emp3@integ-test.com', password: 'TempPassword123!' }),
        });
        emp3Token = (await l3Res.json()).data?.token;
        await fetch(`${BASE_URL}/api/v1/auth/change-password`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${emp3Token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            currentPassword: 'TempPassword123!',
            newPassword: 'Emp3StrongPass123!',
          }),
        });

        // Create Company Holiday on tomorrow (today + 1) and choose endDate = first working day >= today + 2
        const holidayDate = addDaysStr(todayDate, 1);
        const holRes = await fetch(`${BASE_URL}/api/v1/attendance/holidays`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${hrToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            date: holidayDate,
            name: 'Integ Test Mid-Range Holiday',
          }),
        });
        assert.equal(holRes.status, 201);

        let endWorkingDate = addDaysStr(todayDate, 2);
        while (![1, 2, 3, 4, 5, todayDow].includes(getLocalDayOfWeek(endWorkingDate))) {
          endWorkingDate = addDaysStr(endWorkingDate, 1);
        }

        // Apply leave for emp3 across [todayDate .. endWorkingDate] -> holidayDate excluded!
        const applyRes = await fetch(`${BASE_URL}/api/v1/leave`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${emp3Token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            leaveType: 'CASUAL_LEAVE',
            startDate: todayDate,
            endDate: endWorkingDate,
            durationType: 'FULL_DAY',
            reason: 'Planned leave verifying holiday exclusion and auto-absent integration.',
          }),
        });
        assert.equal(applyRes.status, 201);
        const leaveDoc = (await applyRes.json()).data?.leaveRequest;
        assert.ok(leaveDoc.eligibleDates.includes(todayDate));
        assert.ok(!leaveDoc.eligibleDates.includes(holidayDate), 'Holiday must be excluded from eligibleDates');

        // Unrelated manager pm2 cannot approve emp3 leave (403)
        const pm2RejectTry = await fetch(`${BASE_URL}/api/v1/leave/${leaveDoc._id}/approve`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${pm2Token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({}),
        });
        assert.equal(pm2RejectTry.status, 403);

        // Direct Reporting Manager pmUser approves
        const approveRes = await fetch(`${BASE_URL}/api/v1/leave/${leaveDoc._id}/approve`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${pmToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({}),
        });
        assert.equal(approveRes.status, 200);

        // Run auto-absent reconciliation for todayDate -> emp3 must NOT be marked ABSENT, whereas hrUser (no punch & no leave) gets ABSENT
        await runAutoAbsentMarking({
          targetDate: todayDate,
          now: localDateTimeToUtcDate(todayDate, 'Asia/Kolkata', '23:30'),
          actorId: adminUser._id,
          enforceClosingTimeForToday: true,
        });

        const emp3Att = await Attendance.findOne({ employeeId: emp3UserId, attendanceDate: todayDate });
        assert.equal(emp3Att, null, 'Approved leave employee must not be marked ABSENT on approved leave date');
        const hrAtt = await Attendance.findOne({ employeeId: hrUserId, attendanceDate: todayDate });
        assert.equal(hrAtt?.status, 'ABSENT', 'Active non-ADMIN employee without leave or punch is marked ABSENT');
      }
    );

    // --------------------------------------------------------------------------
    // Step 17: HR Leave Override, Cancel & Reporting Manager Reassignment
    // --------------------------------------------------------------------------
    await testCase(
      'Step 17: HR overrides/cancels leave and RM reassignment routes future leave to new RM',
      'INTEGRATION_STEP_17',
      async () => {
        let futureWorkDay = addDaysStr(todayDate, 7);
        while (![1, 2, 3, 4, 5].includes(getLocalDayOfWeek(futureWorkDay))) {
          futureWorkDay = addDaysStr(futureWorkDay, 1);
        }

        // emp2 applies -> pmUser approves -> HR overrides to REJECTED
        const apply1 = await fetch(`${BASE_URL}/api/v1/leave`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${emp2Token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            leaveType: 'SICK_LEAVE',
            startDate: futureWorkDay,
            endDate: futureWorkDay,
            durationType: 'FULL_DAY',
            reason: 'Testing HR override and leave cancellation workflow.',
          }),
        });
        assert.equal(apply1.status, 201);
        const leave1Id = (await apply1.json()).data?.leaveRequest?._id;

        const appr1 = await fetch(`${BASE_URL}/api/v1/leave/${leave1Id}/approve`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${pmToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(appr1.status, 200);

        const over1 = await fetch(`${BASE_URL}/api/v1/leave/${leave1Id}/override`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            decision: 'REJECTED',
            overrideReason: 'Critical delivery schedule conflict.',
          }),
        });
        assert.equal(over1.status, 200);
        assert.equal((await over1.json()).data?.leaveRequest?.status, 'REJECTED');

        // emp3 has RM reassigned pmUser -> pm2User; future leave must route to pm2User
        const reassignRes = await fetch(
          `${BASE_URL}/api/v1/employees/${emp3UserId}/reporting-manager`,
          {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ reportingManagerId: pm2UserId }),
          }
        );
        assert.equal(reassignRes.status, 200);

        const apply2 = await fetch(`${BASE_URL}/api/v1/leave`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${emp3Token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            leaveType: 'CASUAL_LEAVE',
            startDate: futureWorkDay,
            endDate: futureWorkDay,
            durationType: 'FULL_DAY',
            reason: 'Testing leave routing after Reporting Manager reassignment.',
          }),
        });
        assert.equal(apply2.status, 201);
        const leave2 = (await apply2.json()).data?.leaveRequest;
        assert.equal(leave2.assignedApproverId, pm2UserId);

        // Old RM pmUser gets 403; new RM pm2User approves -> HR cancels
        const oldRmTry = await fetch(`${BASE_URL}/api/v1/leave/${leave2._id}/approve`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${pmToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(oldRmTry.status, 403);

        const newRmApprove = await fetch(`${BASE_URL}/api/v1/leave/${leave2._id}/approve`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${pm2Token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(newRmApprove.status, 200);

        const cancelRes = await fetch(`${BASE_URL}/api/v1/leave/${leave2._id}/cancel`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ cancellationReason: 'Plan cancelled by employee request.' }),
        });
        assert.equal(cancelRes.status, 200);
        assert.equal((await cancelRes.json()).data?.leaveRequest?.status, 'CANCELLED');
      }
    );

    // --------------------------------------------------------------------------
    // Step 18: Deactivation Socket Cutoff & Strict Audit Domain Separation
    // --------------------------------------------------------------------------
    await testCase(
      'Step 18: Employee deactivation terminates live Socket.IO session, revokes API access, and keeps HrAuditLog/ActivityLog domains separated',
      'INTEGRATION_STEP_18',
      async () => {
        const empSocket: ClientSocket = ioClient(BASE_URL, {
          auth: { token: empToken },
          transports: ['websocket'],
          reconnection: false,
        });

        await new Promise<void>((resolve, reject) => {
          empSocket.on('connect', () => resolve());
          empSocket.on('connect_error', (err) => reject(err));
          setTimeout(() => reject(new Error('Timeout connecting empSocket')), 3000);
        });

        let deactivatedEventReceived = false;
        let disconnectedAfterDeactivation = false;
        empSocket.on('account:deactivated', () => {
          deactivatedEventReceived = true;
        });
        empSocket.on('disconnect', () => {
          disconnectedAfterDeactivation = true;
        });

        const deactRes = await fetch(`${BASE_URL}/api/v1/employees/${empUser._id}`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${hrToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ isActive: false }),
        });
        assert.equal(deactRes.status, 200);

        await new Promise((r) => setTimeout(r, 250));
        empSocket.disconnect();
        assert.equal(deactivatedEventReceived, true, 'Socket must emit account:deactivated on deactivation');
        assert.equal(disconnectedAfterDeactivation, true, 'Socket must disconnect on deactivation');

        // Stale JWT must be blocked immediately
        const staleMeRes = await fetch(`${BASE_URL}/api/v1/attendance/me/today`, {
          headers: { Authorization: `Bearer ${empToken}` },
        });
        assert.equal(staleMeRes.status, 403);
        assert.equal((await staleMeRes.json()).error?.code, 'ACCOUNT_INACTIVE');

        // Domain audit separation verification
        const [hrLogs, actLogs] = await Promise.all([
          HrAuditLog.find({
            $or: [
              { actorId: { $in: [adminUser._id, hrUserId, pmUser._id, pm2UserId, empUser._id] } },
              { targetUserId: { $in: [empUser._id, emp2UserId, emp3UserId] } },
            ],
          }).lean(),
          ActivityLog.find({ projectId: createdProjectId }).lean(),
        ]);

        assert.ok(hrLogs.length > 0, 'HrAuditLog must contain HRMS events');
        assert.ok(actLogs.length > 0, 'ActivityLog must contain Project events');

        const hrActionSet = new Set<string>(hrLogs.map((l) => l.action));
        const actActionSet = new Set<string>(actLogs.map((l) => l.action));
        assert.ok(hrActionSet.has('USER_DEACTIVATED'));
        assert.ok(hrActionSet.has('LEAVE_REQUEST_APPROVED'));
        assert.ok(actActionSet.has('PROJECT_CREATED'));
        assert.ok(actActionSet.has('COMMENT_ADDED'));
        assert.equal(hrActionSet.has('PROJECT_CREATED'), false, 'HrAuditLog must not contain Project actions');
        assert.equal(actActionSet.has('LEAVE_REQUEST_APPROVED'), false, 'ActivityLog must not contain HRMS actions');
      }
    );
  } finally {
    // --------------------------------------------------------------------------
    // TEARDOWN & CLEANUP
    // --------------------------------------------------------------------------
    console.log('\n--- Teardown: Performing Scoped Integration Test Cleanup ---');
    try {
      await cleanupIntegrationTestData();
      console.log('✔ Scoped integration test data cleaned up.');
    } catch (cleanupErr: any) {
      console.error('Teardown cleanup error:', cleanupErr.message);
    }

    const ioInstance = getIO();
    if (ioInstance) {
      ioInstance.close();
    }

    await new Promise<void>((resolve) => server.close(() => resolve()));
    console.log('✔ Test HTTP server closed.');

    await disconnectDatabase();
    console.log('✔ Disconnected from test database.\n');
  }

  // --------------------------------------------------------------------------
  // Summary
  // --------------------------------------------------------------------------
  console.log('================================================================');
  console.log(`Phase 9.5 Integration Testing Complete`);
  console.log(`Total Workflow Steps Run:    ${testsRun}`);
  console.log(`Total Workflow Steps Passed: ${testsPassed}`);
  console.log(`Total Workflow Steps Failed: ${testsFailed}`);
  console.log('================================================================\n');

  if (testsFailed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runIntegrationWorkflowTests().catch((err) => {
  console.error('Fatal unhandled error during integration workflow testing:', err);
  process.exit(1);
});
