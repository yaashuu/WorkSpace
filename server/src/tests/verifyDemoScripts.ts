process.env.NODE_ENV = 'test';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import mongoose from 'mongoose';
import {
  seedDemo,
  DEMO_ACCOUNTS,
  DEMO_PASSWORD,
  assertDemoEnvironment,
  resolveDemoDatabaseUri,
  assertConnectedDemoDatabase,
} from '../scripts/seedDemo';
import {
  verifyDemoDatabase,
  evaluateDemoAccountsReadOnly,
  AccountAuditInput,
} from '../scripts/verifyDemo';
import {
  connectTestDatabase,
  disconnectDatabase,
  assertTestDatabaseConnection,
} from '../config/database';
import { User } from '../models/User';
import { hashPassword, comparePassword } from '../utils/password';

const execFileAsync = promisify(execFile);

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

async function runCliRejectTest(
  scriptRelPath: string,
  envOverrides: Record<string, string | undefined>,
  cwdOverride?: string
): Promise<{ exitCode: number; output: string }> {
  const serverDir = path.resolve(__dirname, '../..');
  const scriptAbs = path.join(serverDir, scriptRelPath);
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) {
      delete childEnv[k];
    } else {
      childEnv[k] = v;
    }
  }

  const tsxCliAbs = path.join(serverDir, 'node_modules/tsx/dist/cli.mjs');
  try {
    const res = await execFileAsync(process.execPath, [tsxCliAbs, scriptAbs], {
      cwd: cwdOverride ?? serverDir,
      env: childEnv,
      timeout: 20000,
    });
    return { exitCode: 0, output: `${res.stdout}\n${res.stderr}` };
  } catch (err: any) {
    return {
      exitCode: typeof err.code === 'number' ? err.code : 1,
      output: `${err.stdout || ''}\n${err.stderr || ''}\n${err.message || ''}`,
    };
  }
}

async function runTests() {
  console.log('================================================================');
  console.log('WorkSpace — Demo Seed & Read-Only Verifier Security Test Suite');
  console.log('================================================================\n');

  const origNodeEnv = process.env.NODE_ENV;
  const origMongoUri = process.env.MONGODB_URI;

  await testCase('1. Both seedDemo and verifyDemoDatabase reject non-development NODE_ENV values', async () => {
    try {
      process.env.MONGODB_URI = 'mongodb://localhost:27017/workspace';
      for (const badEnv of ['production', 'test', 'staging', 'local', '', undefined]) {
        if (badEnv === undefined) {
          delete process.env.NODE_ENV;
        } else {
          process.env.NODE_ENV = badEnv;
        }

        assert.throws(() => assertDemoEnvironment(), /DEMO_ENVIRONMENT_FORBIDDEN/);
        await assert.rejects(() => seedDemo(), /DEMO_ENVIRONMENT_FORBIDDEN/);
        await assert.rejects(() => verifyDemoDatabase(), /DEMO_ENVIRONMENT_FORBIDDEN/);
      }
    } finally {
      process.env.NODE_ENV = origNodeEnv;
      if (origMongoUri !== undefined) process.env.MONGODB_URI = origMongoUri;
      else delete process.env.MONGODB_URI;
    }
  });

  await testCase('2. Both seedDemo and verifyDemoDatabase reject workspace_test and all non-workspace DB targets', async () => {
    try {
      process.env.NODE_ENV = 'development';
      const badUris = [
        'mongodb://localhost:27017/workspace_test',
        'mongodb://localhost:27017/other_db',
        'mongodb://localhost:27017/production',
        'mongodb://localhost:27017/',
        '',
      ];
      for (const badUri of badUris) {
        process.env.MONGODB_URI = badUri;
        assert.throws(() => resolveDemoDatabaseUri(), /DEMO_DATABASE_TARGET_FORBIDDEN/);
        await assert.rejects(() => seedDemo(), /DEMO_DATABASE_TARGET_FORBIDDEN/);
        await assert.rejects(() => verifyDemoDatabase(), /DEMO_DATABASE_TARGET_FORBIDDEN/);
      }
      process.env.MONGODB_URI = 'mongodb://localhost:27017/workspace';
      const resolved = resolveDemoDatabaseUri();
      assert.equal(resolved.dbName, 'workspace');
    } finally {
      process.env.NODE_ENV = origNodeEnv;
      if (origMongoUri !== undefined) process.env.MONGODB_URI = origMongoUri;
      else delete process.env.MONGODB_URI;
    }
  });

  await testCase('3. CLI subprocess execution blocks production, test, staging, unset NODE_ENV, and workspace_test', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-demo-env-'));
    try {
      const matrix: Array<{
        script: string;
        env: Record<string, string | undefined>;
        cwd?: string;
        pattern: RegExp;
      }> = [
        {
          script: 'src/scripts/seedDemo.ts',
          env: { NODE_ENV: 'production', MONGODB_URI: 'mongodb://localhost:27017/workspace' },
          pattern: /DEMO_ENVIRONMENT_FORBIDDEN/,
        },
        {
          script: 'src/scripts/seedDemo.ts',
          env: { NODE_ENV: 'test', MONGODB_URI: 'mongodb://localhost:27017/workspace_test' },
          pattern: /DEMO_ENVIRONMENT_FORBIDDEN/,
        },
        {
          script: 'src/scripts/seedDemo.ts',
          env: { NODE_ENV: 'staging', MONGODB_URI: 'mongodb://localhost:27017/workspace' },
          pattern: /DEMO_ENVIRONMENT_FORBIDDEN/,
        },
        {
          script: 'src/scripts/seedDemo.ts',
          env: { NODE_ENV: undefined, MONGODB_URI: 'mongodb://localhost:27017/workspace' },
          cwd: tmpDir,
          pattern: /DEMO_ENVIRONMENT_FORBIDDEN/,
        },
        {
          script: 'src/scripts/seedDemo.ts',
          env: { NODE_ENV: 'development', MONGODB_URI: 'mongodb://localhost:27017/workspace_test' },
          pattern: /DEMO_DATABASE_TARGET_FORBIDDEN/,
        },
        {
          script: 'src/scripts/verifyDemo.ts',
          env: { NODE_ENV: 'production', MONGODB_URI: 'mongodb://localhost:27017/workspace' },
          pattern: /DEMO_ENVIRONMENT_FORBIDDEN/,
        },
        {
          script: 'src/scripts/verifyDemo.ts',
          env: { NODE_ENV: 'test', MONGODB_URI: 'mongodb://localhost:27017/workspace_test' },
          pattern: /DEMO_ENVIRONMENT_FORBIDDEN/,
        },
        {
          script: 'src/scripts/verifyDemo.ts',
          env: { NODE_ENV: 'development', MONGODB_URI: 'mongodb://localhost:27017/other_db' },
          pattern: /DEMO_DATABASE_TARGET_FORBIDDEN/,
        },
      ];

      for (const item of matrix) {
        const res = await runCliRejectTest(item.script, item.env, item.cwd);
        assert.notEqual(res.exitCode, 0, `${item.script} should exit non-zero for ${JSON.stringify(item.env)}`);
        assert.match(res.output, item.pattern);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await testCase('4. Static audit: verifyDemo.ts is strictly read-only and neither script logs plaintext password or hashes', async () => {
    const verifySrc = fs.readFileSync(path.resolve(__dirname, '../scripts/verifyDemo.ts'), 'utf8');
    const seedSrc = fs.readFileSync(path.resolve(__dirname, '../scripts/seedDemo.ts'), 'utf8');

    // verifyDemo must not import or call seedDemo or perform DB mutations
    assert.equal(/\bseedDemo\s*\(/.test(verifySrc), false, 'verifyDemo.ts must not invoke seedDemo()');
    for (const mutPattern of [
      /\.create\s*\(/,
      /\.save\s*\(/,
      /\.updateOne\s*\(/,
      /\.updateMany\s*\(/,
      /\.findOneAndUpdate\s*\(/,
      /\.deleteOne\s*\(/,
      /\.deleteMany\s*\(/,
      /\.insertOne\s*\(/,
      /\.insertMany\s*\(/,
      /\.bulkWrite\s*\(/,
      /getOrCreateAttendanceSettings\s*\(/,
    ]) {
      assert.equal(mutPattern.test(verifySrc), false, `verifyDemo.ts contains forbidden mutation pattern: ${mutPattern}`);
    }

    // seedDemo must enforce mustChangePassword: true on newly created accounts and avoid printing '1234'
    assert.match(seedSrc, /mustChangePassword:\s*true/);
    const seedLogLines = seedSrc.split(/\r?\n/).filter((l) => /console\.(log|warn|error)/.test(l));
    for (const line of seedLogLines) {
      assert.equal(line.includes('1234'), false, `seedDemo console log must not expose demo password: ${line}`);
      assert.equal(line.includes('passwordHash'), false, `seedDemo console log must not expose passwordHash: ${line}`);
    }
    const verifyLogLines = verifySrc.split(/\r?\n/).filter((l) => /console\.(log|warn|error)/.test(l));
    for (const line of verifyLogLines) {
      assert.equal(line.includes('1234'), false, `verifyDemo console log must not expose demo password: ${line}`);
      assert.equal(line.includes('passwordHash'), false, `verifyDemo console log must not expose passwordHash: ${line}`);
    }
  });

  await testCase('5. evaluateDemoAccountsReadOnly verifies 10/10 valid accounts and catches missing, conflict, inactive, mustChangePassword=false, wrong password, and duplicate cases', async () => {
    const validHash = await hashPassword(DEMO_PASSWORD);
    const wrongHash = await hashPassword('NotDemoPassword1!');
    const mkUser = (overrides: Partial<AccountAuditInput> & { email: string; globalRole: string }): AccountAuditInput => ({
      _id: new mongoose.Types.ObjectId(),
      isActive: true,
      mustChangePassword: true,
      passwordHash: validHash,
      ...overrides,
    });

    const fullValidSet: AccountAuditInput[] = DEMO_ACCOUNTS.map((a) =>
      mkUser({ email: a.email, globalRole: a.globalRole })
    );

    const passRes = await evaluateDemoAccountsReadOnly(fullValidSet);
    assert.equal(passRes.allPassed, true);
    assert.equal(passRes.expectedCount, 10);
    assert.equal(passRes.foundCount, 10);
    assert.equal(passRes.correctRoleCount, 10);
    assert.equal(passRes.activeCount, 10);
    assert.equal(passRes.validPasswordCount, 10);
    assert.equal(passRes.mustChangePasswordCount, 10);
    assert.equal(passRes.missingAccounts.length, 0);
    assert.equal(passRes.conflictingOrFailedAccounts.length, 0);

    // Missing account fails
    const missingSet = fullValidSet.filter((u) => u.email !== 'employee5@gmail.com');
    const missingRes = await evaluateDemoAccountsReadOnly(missingSet);
    assert.equal(missingRes.allPassed, false);
    assert.deepEqual(missingRes.missingAccounts, ['employee5@gmail.com']);

    // Role conflict fails cleanly (never silently tolerated)
    const conflictSet = fullValidSet.map((u) =>
      u.email === 'employee0@gmail.com' ? { ...u, globalRole: 'USER' } : u
    );
    const conflictRes = await evaluateDemoAccountsReadOnly(conflictSet);
    assert.equal(conflictRes.allPassed, false);
    assert.equal(conflictRes.correctRoleCount, 9);
    assert.ok(conflictRes.conflictingOrFailedAccounts.some((c) => c.email === 'employee0@gmail.com'));

    // mustChangePassword === false fails
    const noResetSet = fullValidSet.map((u) =>
      u.email === 'admin0@gmail.com' ? { ...u, mustChangePassword: false } : u
    );
    const noResetRes = await evaluateDemoAccountsReadOnly(noResetSet);
    assert.equal(noResetRes.allPassed, false);
    assert.equal(noResetRes.mustChangePasswordCount, 9);

    // Inactive account fails
    const inactiveSet = fullValidSet.map((u) =>
      u.email === 'manager0@gmail.com' ? { ...u, isActive: false } : u
    );
    const inactiveRes = await evaluateDemoAccountsReadOnly(inactiveSet);
    assert.equal(inactiveRes.allPassed, false);
    assert.equal(inactiveRes.activeCount, 9);

    // Wrong password hash fails
    const wrongPassSet = fullValidSet.map((u) =>
      u.email === 'hrmanager0@gmail.com' ? { ...u, passwordHash: wrongHash } : u
    );
    const wrongPassRes = await evaluateDemoAccountsReadOnly(wrongPassSet);
    assert.equal(wrongPassRes.allPassed, false);
    assert.equal(wrongPassRes.validPasswordCount, 9);

    // Duplicate email fails
    const dupSet = [...fullValidSet, mkUser({ email: 'employee1@gmail.com', globalRole: 'EMPLOYEE' })];
    const dupRes = await evaluateDemoAccountsReadOnly(dupSet);
    assert.equal(dupRes.allPassed, false);
    assert.ok(dupRes.conflictingOrFailedAccounts.some((c) => c.email === 'employee1@gmail.com'));
  });

  await connectTestDatabase();
  try {
    assertTestDatabaseConnection();

    await testCase('6. Live connected workspace_test DB guard rejects non-workspace connection, while bcrypt roundtrip verifies 1234', async () => {
      process.env.NODE_ENV = 'development';
      try {
        assert.throws(() => assertConnectedDemoDatabase(), /DEMO_DATABASE_TARGET_FORBIDDEN/);
      } finally {
        process.env.NODE_ENV = origNodeEnv;
      }

      const testEmail = 'demo-script-check@demo-test.com';
      await User.deleteMany({ email: testEmail });
      try {
        const hash = await hashPassword(DEMO_PASSWORD);
        const created = await User.create({
          email: testEmail,
          passwordHash: hash,
          fullName: 'employee0',
          globalRole: 'EMPLOYEE',
          isActive: true,
          mustChangePassword: true,
        });
        assert.equal(created.mustChangePassword, true);
        assert.equal(created.isActive, true);
        assert.equal(await comparePassword(DEMO_PASSWORD, created.passwordHash), true);
        assert.equal(await comparePassword('wrong', created.passwordHash), false);
      } finally {
        await User.deleteMany({ email: testEmail });
      }
    });
  } finally {
    await disconnectDatabase();
  }

  console.log('\n================================================================');
  console.log(`Demo Scripts Security Test Summary: ${passed} Passed, ${failed} Failed`);
  console.log('================================================================\n');

  process.exit(failed > 0 ? 1 : 0);
}

runTests().catch((err) => {
  console.error('Unhandled error in demo scripts test suite:', err);
  process.exit(1);
});
