# WorkSpace — Demo Data Guide

> [!CAUTION]
> **LOCAL DEVELOPMENT ONLY — DO NOT DEPLOY DEMO CREDENTIALS TO PRODUCTION:**  
> All newly seeded demo accounts use the temporary local-only password `1234`, hashed via `bcryptjs` inside `server/src/scripts/seedDemo.ts` with `mustChangePassword: true`. Upon first login, users must complete the mandatory password-change flow using a strong password (`>= 8` chars, letters, numbers & symbols). Both `seed:demo` and `verify:demo` strictly execute **only** when `NODE_ENV === 'development'` and `MONGODB_URI` targets database `workspace` (refusing `production`, `test`, unset/other environments, `workspace_test`, and any other database name).

---

## 1. Quick Commands

```bash
# Populate full HRMS + Project demo data (idempotent, conflict-safe, development/workspace only)
npm run seed:demo

# Strictly READ-ONLY database verification (0 writes; fails if any required account/data check fails)
npm run verify:demo
```

---

## 2. Seeded Demo Accounts (Initial Temporary Password `1234`, `mustChangePassword: true`)

| Name | Email | Role | Reporting Manager | Employment Type | Role Scope |
|---|---|---|---|---|---|
| `admin0` | `admin0@gmail.com` | `ADMIN` | — | — | Organization Admin; owns demo projects & Admin-PM DMs |
| `hrmanager0` | `hrmanager0@gmail.com` | `HR_MANAGER` | *None* | `FULL_TIME` | HR governance, holidays, attendance corrections & leave oversight |
| `manager0` | `manager0@gmail.com` | `MANAGER` | *None* | `FULL_TIME` | Primary PM for `NEXUS` & `AURORA`; Reporting Manager for `employee0..2` |
| `manager1` | `manager1@gmail.com` | `MANAGER` | *None* | `FULL_TIME` | Primary PM for `HORIZON`; Reporting Manager for `employee3..5` |
| `employee0` | `employee0@gmail.com` | `EMPLOYEE` | `manager0` | `FULL_TIME` | Member of `NEXUS` |
| `employee1` | `employee1@gmail.com` | `EMPLOYEE` | `manager0` | `FULL_TIME` | Member of `NEXUS` & `AURORA`; pending join request on `HORIZON` |
| `employee2` | `employee2@gmail.com` | `EMPLOYEE` | `manager0` | `PART_TIME` | Member of `NEXUS`; rejected join request on `AURORA` |
| `employee3` | `employee3@gmail.com` | `EMPLOYEE` | `manager1` | `FULL_TIME` | Member of `HORIZON` |
| `employee4` | `employee4@gmail.com` | `EMPLOYEE` | `manager1` | `CONTRACT` | Member of `HORIZON` & `AURORA`; pending invitation to `NEXUS` |
| `employee5` | `employee5@gmail.com` | `EMPLOYEE` | `manager1` | `INTERN` | Pending join request on `AURORA`; incomplete attendance + pending correction |

---

## 3. Seeded Demo Entities

### Project Management Domain
- **3 Projects:**
  - `NEXUS` (`Nexus Core Platform`) — `PRIVATE`, Primary PM `manager0`
  - `HORIZON` (`Horizon Customer Portal`) — `PUBLIC`, Primary PM `manager1`
  - `AURORA` (`Aurora Design System`) — `PUBLIC`, Primary PM `manager0`
- **Invitations & Join Requests:** Pending SHA-256 invitation (`NEXUS` -> `employee4`), plus `PENDING`, `APPROVED`, and `REJECTED` join requests across `HORIZON` and `AURORA`.
- **Kanban & Comments:** 14 tasks across all 5 statuses (`BACKLOG`, `TODO`, `IN_PROGRESS`, `TESTING`, `DONE`) and priorities (`LOW`, `MEDIUM`, `HIGH`, `URGENT`), plus member task comments and project `ActivityLog` entries.
- **Chat & Notifications:** `PROJECT_GROUP` threads for all 3 projects, 2 isolated 2-party `ADMIN_PM_DM` threads (`admin0<->manager0`, `admin0<->manager1`), and read/unread notifications across all 5 notification types.

### HRMS Domain
- **Attendance Settings & Holidays:** `DEFAULT` settings (`Asia/Kolkata`, `09:30`–`18:30`, 15m grace, Mon–Fri `[1, 2, 3, 4, 5]`) and 3 holidays (`2026-12-25` Christmas Day, `2027-01-01` New Year Holiday, `2027-01-26` Republic Day).
- **Attendance & Corrections:** 9 recent working-day attendance records showcasing `PRESENT`, `LATE`, `HALF_DAY`, `ABSENT` (`AUTO_ABSENT`), `INCOMPLETE` (`checkOutTime: null`), and `CORRECTION_REQUEST` source, paired with `PENDING`, `APPROVED`, and `REJECTED` correction requests.
- **Leave Requests:** 7 future-week leave requests covering `CASUAL_LEAVE`, `SICK_LEAVE`, `UNPAID_LEAVE`, `FULL_DAY` and `HALF_DAY`, `PENDING`, `APPROVED`, `REJECTED`, `WITHDRAWN`, `CANCELLED`, plus an HR-overridden decision (`previousDecision` snapshot) and `HrAuditLog` entries.

---

## 4. Idempotency & Conflict Safety Rules

1. **Zero Destructive Drops:** Collections are never dropped or cleared. Unrelated users, projects, tasks, and attendance/leave records remain untouched.
2. **Existing Data Preservation:** If an account already exists with matching `globalRole` (e.g., an existing `admin0@gmail.com` Admin), `seed:demo` reuses it without overwriting its password, display name, `mustChangePassword` flag, or active status.
3. **Conflict Reporting:** If a target database contains an account using a demo email with a conflicting `globalRole` (e.g. an un-migrated `USER`), `seed:demo` preserves that account intact and logs a `[CONFLICT]` entry. **`verify:demo` is strictly read-only** (never auto-seeds or repairs records) and fails cleanly whenever any required account is missing, conflicting, inactive, missing `mustChangePassword: true`, or fails password verification.
4. **Rerun Guarantee:** Running `npm run seed:demo` a second time reports `created=0` across all 18 tracked entity groups.
5. **Strict Environment & Target DB Allowlist:** Both `seed:demo` and `verify:demo` refuse execution unless `NODE_ENV === 'development'` and the live connected database name equals `workspace`. `production`, `test`, arbitrary/unset environments, `workspace_test`, and all other databases are blocked before any database reads or writes occur.
