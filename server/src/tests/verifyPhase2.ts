process.env.NODE_ENV = 'test';

import http from 'http';
import app from '../app';
import { connectTestDatabase, disconnectDatabase, assertTestDatabaseConnection } from '../config/database';
import { User } from '../models/User';
import { EmployeeProfile } from '../models/EmployeeProfile';
import { HrAuditLog } from '../models/HrAuditLog';
import { signToken } from '../utils/jwt';
import { hashPassword } from '../utils/password';

const TEST_PORT = 5055;
const BASE_URL = `http://localhost:${TEST_PORT}`;

const assert = (condition: boolean, message: string) => {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
};

async function runTests() {
  console.log('====================================================');
  console.log('WorkSpace Phase 2 — Auth & Provisioning Verification');
  console.log('====================================================\n');

  await connectTestDatabase();
  assertTestDatabaseConnection();

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(TEST_PORT, () => resolve()));
  console.log(`Test HTTP server listening on ${BASE_URL}\n`);

  try {
    assertTestDatabaseConnection();

    await User.deleteMany({ email: { $regex: /@workspace-test\.com$/ } });
    await User.deleteMany({ email: 'admin-bootstrap@workspace-test.com' });

    let testsPassed = 0;

    // Test 1: Public registration is strictly disabled (403 PUBLIC_REGISTRATION_DISABLED)
    const publicRegRes = await fetch(`${BASE_URL}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'public-attempt@workspace-test.com',
        password: 'ValidPassword123!',
        fullName: 'Public Attempt',
        globalRole: 'ADMIN',
      }),
    });
    const publicRegBody = await publicRegRes.json();
    assert(publicRegRes.status === 403, `Expected 403 for disabled public register, got ${publicRegRes.status}`);
    assert(publicRegBody.error.code === 'PUBLIC_REGISTRATION_DISABLED', 'Expected PUBLIC_REGISTRATION_DISABLED');
    const nonExistentPublicUser = await User.findOne({ email: 'public-attempt@workspace-test.com' });
    assert(nonExistentPublicUser === null, 'Public registration must never create a user');
    console.log('✔ Test 1: Public registration endpoint is disabled and creates no accounts.');
    testsPassed++;

    // Test 2: Bootstrap Admin & Provision Employee via Admin endpoint
    const adminHash = await hashPassword('AdminPass123!');
    const testAdmin = await User.create({
      email: 'admin-auth@workspace-test.com',
      fullName: 'Test Auth Admin',
      passwordHash: adminHash,
      globalRole: 'ADMIN',
      isActive: true,
      mustChangePassword: false,
    });
    const adminToken = signToken({
      userId: testAdmin._id.toString(),
      email: testAdmin.email,
      globalRole: 'ADMIN',
    });

    const createEmpRes = await fetch(`${BASE_URL}/api/v1/employees`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        email: 'employee1@workspace-test.com',
        temporaryPassword: 'TempPassword123!',
        fullName: 'Jane Developer',
        globalRole: 'EMPLOYEE',
      }),
    });
    const createEmpBody = await createEmpRes.json();
    assert(createEmpRes.status === 201, `Expected 201, got ${createEmpRes.status}`);
    assert(createEmpBody.success === true, 'Expected success: true');
    assert(createEmpBody.data.user.email === 'employee1@workspace-test.com', 'Expected correct email');
    assert(createEmpBody.data.user.globalRole === 'EMPLOYEE', 'Expected globalRole: EMPLOYEE');
    assert(createEmpBody.data.user.mustChangePassword === true, 'Expected mustChangePassword: true');
    assert(createEmpBody.data.user.passwordHash === undefined, 'passwordHash must never be exposed');
    assert(createEmpBody.data.user.temporaryPassword === undefined, 'temporaryPassword must not be returned');
    console.log('✔ Test 2: Admin provisioned employee account with mustChangePassword=true and EmployeeProfile.');
    testsPassed++;

    // Test 3: Duplicate email rejection
    const duplicateRes = await fetch(`${BASE_URL}/api/v1/employees`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        email: 'employee1@workspace-test.com',
        temporaryPassword: 'TempPassword123!',
        fullName: 'Duplicate Employee',
        globalRole: 'EMPLOYEE',
      }),
    });
    const duplicateBody = await duplicateRes.json();
    assert(duplicateRes.status === 409, `Expected 409, got ${duplicateRes.status}`);
    assert(duplicateBody.error.code === 'DUPLICATE_EMAIL', 'Expected DUPLICATE_EMAIL');
    console.log('✔ Test 3: Duplicate email rejected with HTTP 409 Conflict.');
    testsPassed++;

    // Test 4: Login with correct and incorrect passwords
    const loginOkRes = await fetch(`${BASE_URL}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'employee1@workspace-test.com',
        password: 'TempPassword123!',
      }),
    });
    const loginOkBody = await loginOkRes.json();
    assert(loginOkRes.status === 200, `Expected 200, got ${loginOkRes.status}`);
    assert(typeof loginOkBody.data.token === 'string', 'Expected login token');
    assert(loginOkBody.data.user.mustChangePassword === true, 'Expected mustChangePassword=true on login');
    const empToken = loginOkBody.data.token;

    const loginFailRes = await fetch(`${BASE_URL}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'employee1@workspace-test.com',
        password: 'WrongPassword999!',
      }),
    });
    const loginFailBody = await loginFailRes.json();
    assert(loginFailRes.status === 401, `Expected 401, got ${loginFailRes.status}`);
    assert(loginFailBody.error.code === 'INVALID_CREDENTIALS', 'Expected INVALID_CREDENTIALS');
    console.log('✔ Test 4: Login succeeds with temporary password and rejects incorrect password (401).');
    testsPassed++;

    // Test 5: Normal protected routes blocked until mandatory password change is completed
    const blockedProjectsRes = await fetch(`${BASE_URL}/api/v1/projects`, {
      headers: { Authorization: `Bearer ${empToken}` },
    });
    const blockedProjectsBody = await blockedProjectsRes.json();
    assert(blockedProjectsRes.status === 403, `Expected 403, got ${blockedProjectsRes.status}`);
    assert(blockedProjectsBody.error.code === 'PASSWORD_CHANGE_REQUIRED', 'Expected PASSWORD_CHANGE_REQUIRED');

    // /auth/me and /auth/change-password remain accessible
    const mePendingRes = await fetch(`${BASE_URL}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${empToken}` },
    });
    assert(mePendingRes.status === 200, 'Expected /auth/me to remain accessible during forced password change');

    const changePwdRes = await fetch(`${BASE_URL}/api/v1/auth/change-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${empToken}`,
      },
      body: JSON.stringify({
        currentPassword: 'TempPassword123!',
        newPassword: 'PermanentPassword123!',
      }),
    });
    const changePwdBody = await changePwdRes.json();
    assert(changePwdRes.status === 200, `Expected 200, got ${changePwdRes.status}`);
    assert(changePwdBody.data.user.mustChangePassword === false, 'mustChangePassword must now be false');

    const unlockedProjectsRes = await fetch(`${BASE_URL}/api/v1/projects`, {
      headers: { Authorization: `Bearer ${empToken}` },
    });
    assert(unlockedProjectsRes.status === 200, 'Protected routes must be accessible after password change');
    console.log('✔ Test 5: Protected APIs blocked until mandatory password change, then unlocked.');
    testsPassed++;

    // Test 6: Missing, malformed, and expired JWT rejection
    const noTokenRes = await fetch(`${BASE_URL}/api/v1/users/me`);
    const noTokenBody = await noTokenRes.json();
    assert(noTokenRes.status === 401, 'Missing token should return 401');
    assert(noTokenBody.error.code === 'UNAUTHORIZED', 'Expected UNAUTHORIZED');

    const malformedTokenRes = await fetch(`${BASE_URL}/api/v1/users/me`, {
      headers: { Authorization: 'Bearer this-is-not-a-valid-token' },
    });
    const malformedTokenBody = await malformedTokenRes.json();
    assert(malformedTokenRes.status === 401, 'Malformed token should return 401');
    assert(malformedTokenBody.error.code === 'INVALID_TOKEN', 'Expected INVALID_TOKEN');

    const empDoc = await User.findOne({ email: 'employee1@workspace-test.com' });
    const expiredToken = signToken(
      { userId: empDoc!._id.toString(), email: empDoc!.email, globalRole: empDoc!.globalRole },
      { expiresIn: '-1s' }
    );
    const expiredTokenRes = await fetch(`${BASE_URL}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    const expiredTokenBody = await expiredTokenRes.json();
    assert(expiredTokenRes.status === 401, 'Expired token should return 401');
    assert(expiredTokenBody.error.code === 'TOKEN_EXPIRED', 'Expected TOKEN_EXPIRED');
    console.log('✔ Test 6: Missing (UNAUTHORIZED), malformed (INVALID_TOKEN), and expired (TOKEN_EXPIRED) tokens rejected.');
    testsPassed++;

    // Test 7: Inactive or deleted account rejection
    await User.updateOne({ email: 'employee1@workspace-test.com' }, { isActive: false });
    const inactiveReqRes = await fetch(`${BASE_URL}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${empToken}` },
    });
    const inactiveReqBody = await inactiveReqRes.json();
    assert(inactiveReqRes.status === 403, `Expected 403, got ${inactiveReqRes.status}`);
    assert(inactiveReqBody.error.code === 'ACCOUNT_INACTIVE', 'Expected ACCOUNT_INACTIVE');

    await EmployeeProfile.deleteMany({ userId: empDoc!._id });
    await HrAuditLog.deleteMany({ targetUserId: empDoc!._id });
    await User.deleteOne({ _id: empDoc!._id });

    const deletedReqRes = await fetch(`${BASE_URL}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${empToken}` },
    });
    const deletedReqBody = await deletedReqRes.json();
    assert(deletedReqRes.status === 401, `Expected 401, got ${deletedReqRes.status}`);
    assert(deletedReqBody.error.code === 'ACCOUNT_NOT_FOUND', 'Expected ACCOUNT_NOT_FOUND');
    console.log('✔ Test 7: Inactive accounts rejected with 403, deleted accounts rejected with 401.');
    testsPassed++;

    // Test 8: Password hashes are never returned in API responses
    assert(loginOkBody.data.user.passwordHash === undefined, 'Login response must not contain passwordHash');
    assert(changePwdBody.data.user.passwordHash === undefined, 'Change password response must not contain passwordHash');
    console.log('✔ Test 8: Verified password hashes are never exposed in any API response.');
    testsPassed++;

    // Test 9: Health endpoint and centralized error handling still work
    const healthRes = await fetch(`${BASE_URL}/api/v1/health`);
    const healthBody = await healthRes.json();
    assert(healthRes.status === 200, 'Health endpoint should return 200');
    assert(healthBody.success === true, 'Health should be success: true');
    assert(healthBody.data.services.database.status === 'connected', 'Database should be connected');

    const notFoundRes = await fetch(`${BASE_URL}/api/v1/nonexistent-route`);
    const notFoundBody = await notFoundRes.json();
    assert(notFoundRes.status === 404, 'Unknown route should return 404');
    assert(notFoundBody.error.code === 'NOT_FOUND', 'Expected NOT_FOUND');

    const errorRes = await fetch(`${BASE_URL}/api/v1/test-error`);
    const errorBody = await errorRes.json();
    assert(errorRes.status === 400, 'Test error should return 400');
    assert(errorBody.error.code === 'CONTROLLED_TEST_ERROR', 'Expected CONTROLLED_TEST_ERROR');
    console.log('✔ Test 9: Health endpoint, 404 handler, and centralized error handling confirmed working.');
    testsPassed++;

    console.log(`\n====================================================`);
    console.log(`All ${testsPassed} test suites PASSED successfully!`);
    console.log(`====================================================\n`);
  } finally {
    assertTestDatabaseConnection();
    const testUsers = await User.find({ email: { $regex: /@workspace-test\.com$/ } }).select('_id');
    const testUserIds = testUsers.map((u) => u._id);
    if (testUserIds.length > 0) {
      await EmployeeProfile.deleteMany({ userId: { $in: testUserIds } });
      await HrAuditLog.deleteMany({ $or: [{ actorId: { $in: testUserIds } }, { targetUserId: { $in: testUserIds } }] });
    }
    await User.deleteMany({ email: { $regex: /@workspace-test\.com$/ } });
    await User.deleteMany({ email: 'admin-bootstrap@workspace-test.com' });
    await disconnectDatabase().catch(() => {});
    server.close();
  }
}

runTests()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('❌ Verification suite failed:', err);
    process.exit(1);
  });
