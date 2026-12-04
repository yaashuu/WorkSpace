# WorkSpace — Testing & Verification Guide

All automated verification suites live in `server/src/tests/` and execute directly via `tsx`. Every suite enforces `assertTestDatabaseConnection()` so tests run exclusively against `MONGODB_TEST_URI` (`*_test`) and refuse to touch development or production databases.

---

## 1. Prerequisites

1. MongoDB running at `mongodb://localhost:27017`
2. `server/.env` configured with `MONGODB_TEST_URI=mongodb://localhost:27017/workspace_test` (or default `_test` fallback)

---

## 2. Complete Backend Test Suite Catalog (`server/package.json`)

| npm Script | Target File | Focus Area |
|---|---|---|
| `npm run test` | `verifyPhase2.ts` | Auth login, disabled register, forced first-login password change & JWT claims |
| `npm run test:phase3` | `verifyPhase3.ts` | Project creation, `PUBLIC`/`PRIVATE` isolation, visibility edits & PM assignment *(Test 14 topology-skips on standalone MongoDB)* |
| `npm run test:phase4` | `verifyPhase4.ts` | SHA-256 invitation tokens, email-locked invites, join requests *(Test 17 topology-skips on standalone MongoDB)* |
| `npm run test:phase5` | `verifyPhase5.ts` | Kanban columns, $O(1)$ fractional ordering, assignee validation & comments |
| `npm run test:phase6` | `verifyPhase6.ts` | `PROJECT_GROUP` & 2-party `ADMIN_PM_DM` messaging & membership eviction |
| `npm run test:phase7` | `verifyPhase7.ts` | Notifications across task/join workflows & `ActivityLog` persistence |
| `npm run test:managers` | `verifyEligibleManagers.ts` | `/users/eligible-managers` strictly returns active `MANAGER` accounts |
| `npm run test:isolation` | `verifyDatabaseIsolation.ts` | Database safety guards, `assertTestDatabaseConnection()` & non-`_test` rejection |
| `npm run test:security` | `verifySecurityHardening.ts` | Helmet headers, CORS origin checking, payload limits, JWT tamper rejection & rate limits |
| `npm run test:authz` | `verifyAuthorizationSecurity.ts` | BOLA/IDOR isolation & cross-project privilege boundary checks |
| `npm run test:validation` | `verifyInputValidationSecurity.ts` | Strict `.strict()` Zod schema validation & NoSQL injection defense |
| `npm run test:concurrency` | `verifyTaskConcurrency.ts` | Concurrent Kanban `version` Optimistic Concurrency Control (`409` conflicts) |
| `npm run test:socket-security` | `verifySocketSecurity.ts` | Socket.IO handshake JWT auth, room authorization, revocation eviction & inactive disconnect |
| `npm run test:integration` | `verifyIntegrationWorkflows.ts` | End-to-end 18-step workflow suite spanning Auth, Employee onboarding, RM hierarchy, Kanban, Socket events, Attendance/Corrections/CSV, Leave/Holidays/Auto-Absent/Override/Cancel, Deactivation cutoff & `HrAuditLog`/`ActivityLog` domain separation |
| `npm run test:hrms-phase1` | `verifyHrmsPhase1.ts` | HRMS Role model, provisioning, RM hierarchy, demotion/deactivation locks & TOCTOU concurrency |
| `npm run test:hrms-phase2` | `verifyHrmsPhase2.ts` | Role-scoped directory pagination, My Team classification, self-service profile & anti-oracle `403` |
| `npm run test:hrms-phase3` | `verifyHrmsPhase3.ts` | Attendance check-in/out, `Asia/Kolkata` timezone boundaries, 15m grace, 50% half-day, corrections, auto-absent scheduler, HR_MANAGER self-service & CSV formula injection defense |
| `npm run test:hrms-phase4` | `verifyHrmsPhase4.ts` | Leave application, holiday/weekend exclusion in `eligibleDates`, overlap unique index, hierarchical RM/HR/Admin approvals, override history, withdrawal, cancellation & leave-to-auto-absent integration |
| `npm run test:demo-scripts` | `verifyDemoScripts.ts` | Environment/target-DB guards (`NODE_ENV === 'development'` & `workspace` only), strictly read-only `verifyDemo.ts` static + evaluator checks (`mustChangePassword: true`, password check, missing/conflict/inactive failures) |

---

## 3. Running Builds, Typechecks & Demo Verification

```bash
# Run frontend & backend TypeScript compilation and builds
npm run typecheck
npm run build

# Verify integration suite & HRMS core suites from root
npm run test:integration
npm run test:hrms

# Verify idempotent demo seed & integrity checks
npm run seed:demo
npm run verify:demo
```

---

## 4. Standalone MongoDB vs Replica Set Behavior

When executing `test:phase3` or `test:phase4` on a **standalone MongoDB** server (`localhost:27017` without `--replSet`):
- `checkTransactionSupport()` detects standalone topology cleanly.
- `test:phase3` **Test 14** and `test:phase4` **Test 17** test native replica-set session abort rollback semantics and therefore log an explicit **`SKIPPED (topology-constrained)`** notice rather than failing falsely.
- Production application workflows automatically apply application-level compensating rollbacks on standalone instances and native multi-document ACID transactions on replica sets.
