# WorkSpace Phase 1 Migration & Role Model Guide

This document explains how to safely migrate an existing WorkSpace MongoDB database from the legacy `ADMIN | USER` role model to the Phase 1 HRMS & Project Management role model (`ADMIN | HR_MANAGER | MANAGER | EMPLOYEE`).

---

## 1. Backup Recommendation

**A full database backup (`mongodump`) is strongly recommended before running the migration in any non-disposable environment.**

```bash
mongodump --uri="<YOUR_MONGODB_URI>" --out="./backups/pre-phase1-$(date +%Y%m%d-%H%M%S)"
```

---

## 2. What Data Is Changed

The migration script (`server/src/scripts/migratePhase1.ts`) performs the following **non-destructive, idempotent** updates:

1. **`User` collection (`users`):**
   - Converts all documents with `globalRole: 'USER'` to `globalRole: 'EMPLOYEE'`.
   - Preserves all `ADMIN` records unchanged.
   - Preserves all existing `_id` values, `passwordHash` values, `email`, `fullName`, `avatarUrl`, and `isActive` flags.
   - Sets `mustChangePassword: false` on existing user documents that do not already have this field, ensuring existing users are **not** unexpectedly forced to reset passwords.
   - Does **not** automatically infer `MANAGER` from legacy `Project.primaryManagerId` assignments. Existing Primary Project Managers retain their project-level authority via `Project.primaryManagerId`, and an Administrator can explicitly promote eligible users to `MANAGER` via the Employees interface or `PATCH /api/v1/employees/:id`.

2. **`EmployeeProfile` collection (`employeeprofiles`) & `Counter` collection (`counters`):**
   - Synchronizes the `employeeCode` atomic sequence counter (`counters._id = 'employeeCode'`) with the highest existing `EMP-XXXX` suffix.
   - Creates an `EmployeeProfile` document (with a unique `EMP-XXXX` employee code, `reportingManagerId: null`, `employmentStatus` matching `user.isActive`, and `joiningDate` defaulted to `user.createdAt`) for every non-`ADMIN` user (`EMPLOYEE`, `MANAGER`, `HR_MANAGER`) that does not already have one.
   - Never overwrites existing `EmployeeProfile` documents.

3. **Preserved collections (untouched):**
   - `projects`, `projectmemberships`, `projectinvitations`, `joinrequests`, `tasks`, `taskcomments`, `conversations`, `messages`, `notifications`, and `activitylogs` are completely preserved.

---

## 3. How to Run the Migration

From the `server/` directory (with `MONGODB_URI` configured in `server/.env`):

```bash
cd server
npm run migrate:phase1
```

Because the migration is **idempotent**, re-running `npm run migrate:phase1` is safe and will report `0` users migrated and `0` new profiles created if already up to date.

---

## 4. How to Verify Migration Results

After running `npm run migrate:phase1`:

1. Confirm the CLI summary reports `Legacy USER -> EMPLOYEE migrated` and `EmployeeProfiles created`, with zero errors.
2. Verify in `mongosh` (or MongoDB Compass):
   - `db.users.countDocuments({ globalRole: 'USER' })` returns `0`.
   - `db.users.countDocuments({ globalRole: 'ADMIN' })` matches the pre-migration Admin count.
   - `db.employeeprofiles.countDocuments()` equals the count of non-Admin users.
3. Log in as an existing Admin and verify existing projects, memberships, tasks, and chat histories load normally.
4. Optionally promote existing Primary Project Managers to `globalRole: 'MANAGER'` via **Employees -> Manage** so they appear in `GET /api/v1/users/eligible-managers` for new projects and reporting-manager assignments.

---

## 5. Rollback Limitations

- **Loss of distinction between legacy `USER` and `EMPLOYEE`:** Once `USER` is migrated to `EMPLOYEE`, rolling back requires restoring from your `mongodump` backup (or running `db.users.updateMany({ globalRole: 'EMPLOYEE' }, { $set: { globalRole: 'USER' } })`, which would also revert any newly created `EMPLOYEE` accounts if run after Phase 1 goes live).
- **Newly created `HR_MANAGER` / `MANAGER` accounts and `EmployeeProfile` / `HrAuditLog` documents:** If Phase 1 code is reverted to the legacy schema, `HR_MANAGER` and `MANAGER` values will not match the old `['ADMIN', 'USER']` Mongoose enum. Always restore from a pre-migration backup when rolling back across schema versions.
