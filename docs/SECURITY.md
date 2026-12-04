# WorkSpace — Security Architecture & Controls Reference

WorkSpace implements defense-in-depth across authentication, authorization, concurrency, WebSockets, input validation, audit isolation, and deployment hygiene.

---

## 1. Authentication & Credential Controls

1. **Closed-Tenant Provisioning:** Public signup (`POST /api/v1/auth/register`) is disabled and returns `403 PUBLIC_REGISTRATION_DISABLED`. Accounts are provisioned exclusively by `ADMIN` or `HR_MANAGER` (`POST /api/v1/employees`) or bootstrapped via CLI (`npm run seed:admin`).
2. **Mandatory First-Login Password Reset:** Provisioned accounts start with `mustChangePassword: true`. Backend middleware (`authenticate`) and Socket.IO handshake interceptors block all application APIs (`403 PASSWORD_CHANGE_REQUIRED`) and socket connections until `POST /api/v1/auth/change-password` completes.
3. **Strong Password Entropy:** Zod validation requires strong passwords (>= 8 characters with letters, numbers, and special characters) on runtime password changes, admin bootstrap, and employee provisioning. Passwords are hashed using `bcryptjs` with cost factor `12` (`BCRYPT_COST_FACTOR = 12`). `passwordHash` and temporary passwords are omitted from JSON serialization and audit metadata.
4. **Stateless JWT + Stateful Database Verification:** Every authenticated HTTP request (`verifyRequestUser`) and Socket.IO handshake/room event queries MongoDB for fresh `globalRole`, `isActive`, and `mustChangePassword` flags, eliminating stale-claim privilege escalation after role changes or deactivation.

---

## 2. Authorization, Role Boundaries & Anti-Oracle Protections

1. **Hierarchical Provisioning & Modification Guardrails:**
   - Only `ADMIN` can change `globalRole` or create/modify `HR_MANAGER` accounts.
   - `HR_MANAGER` can manage `EMPLOYEE` and `MANAGER` accounts only, preventing vertical privilege escalation or peer HR tampering.
   - Users cannot demote or deactivate themselves (`CANNOT_MODIFY_SELF`).
2. **Anti-Existence-Oracle Responses:**
   - `GET /api/v1/employees/:id` and `GET /api/v1/leave/:id` return `403 FORBIDDEN` identically for both unauthorized existing IDs and non-existent valid ObjectIds when invoked by `EMPLOYEE` or `MANAGER`, preventing enumeration of tenant IDs.
3. **Strict Project Visibility & DM Isolation:**
   - `PRIVATE` projects return `404 PROJECT_NOT_FOUND` (not `403`) to non-members to avoid existence leakage.
   - `ADMIN_PM_DM` conversations verify `participants.length === 2` on both REST requests and Socket.IO `join:conversation` / `message:send` handlers.
   - `HR_MANAGER` is excluded from project operational boards in the UI and has no automatic access to `PRIVATE` projects on backend APIs.

---

## 3. Concurrency, Integrity & Cryptographic Protections

1. **Deadlock-Free Manager Relationship Locks:** `withManagerLock` + `managerAssignmentVersion` inside transactions prevent TOCTOU races between assigning a `MANAGER` as Reporting Manager or Primary PM and demoting/deactivating that `MANAGER`.
2. **Database-Level Partial Unique Leave Overlap Prevention:** Partial unique index `{ employeeId: 1, eligibleDates: 1 }` with `{ isActiveOverlap: true }` prevents concurrent overlapping `PENDING`/`APPROVED` leave submissions atomically.
3. **Attendance Daily Punch Uniqueness:** Unique index `{ employeeId: 1, attendanceDate: 1 }` prevents duplicate check-ins; timestamps are strictly server-generated on self-service check-in/out (`submitCorrectionSchema` / `checkInSchema` reject spoofed fields via `.strict()`).
4. **Invitation Token Hashing:** `generateInvitationToken()` produces 32 random bytes, stores only SHA-256 `tokenHash`, and atomically increments `usedCount` inside `usedCount < maxUses` and expiry bounds.
5. **Optimistic Concurrency Control (Kanban Tasks):** Status transitions and updates validate document `version`, rejecting stale mutations with `409 Conflict`.

---

## 4. Network, Transport & Output Hardening

1. **HTTP Headers, CORS & Limits:** `helmet` (with `x-powered-by` disabled), explicit `CORS_ORIGIN` allowlist (wildcard `*` rejected in `NODE_ENV=production`), `BODY_LIMIT` (`1mb` default), and strict production `JWT_SECRET` length enforcement (`>= 32` characters in `server/src/config/env.ts`).
2. **Tiered Rate Limiting:** `globalApiLimiter`, `loginLimiter`, `changePasswordLimiter`, `registerLimiter`, and `invitationLimiter` throttle volumetric and brute-force abuse.
3. **WebSocket Cutoff & Eviction:** Removing a user from a project immediately invokes `ejectUserFromRooms()`; deactivating an employee immediately invokes `disconnectUserSockets()`, emitting `account:deactivated` and closing active sockets.
4. **CSV Formula Neutralization:** `server/src/utils/attendanceExport.ts` neutralizes values prefixed with spreadsheet control characters (`=`, `+`, `-`, `@`, `\t`, `\r`) before streaming reports.
5. **Test & Demo Seed Safeguards:**
   - `assertTestDatabaseConnection()` refuses any automated test suite unless connected to a `*_test` database.
   - `seedDemo.ts` refuses execution whenever `NODE_ENV=production` (`DEMO_SEED_FORBIDDEN_IN_PRODUCTION`).
