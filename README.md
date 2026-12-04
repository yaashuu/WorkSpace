# WorkSpace — Full-Stack HRMS & Project Management Platform

WorkSpace is a single-tenant enterprise **Human Resource Management System (HRMS)** and **Real-Time Project Management** platform built with **React**, **TypeScript**, **Node.js**, **Express.js**, **MongoDB / Mongoose**, **JWT**, **Zod**, and **Socket.IO**.

---

## Core Capabilities

### Human Resource Management (HRMS)
- **Strict Role-Based Provisioning & Onboarding:** Closed-tenant model where public self-registration is disabled (`403 PUBLIC_REGISTRATION_DISABLED`). Only `ADMIN` (or `HR_MANAGER` within role boundaries) can provision accounts, enforcing mandatory first-login password reset (`mustChangePassword: true`).
- **Employee Directory & Reporting Hierarchy:** Centralized `EmployeeProfile` records with unique auto-incrementing employee codes (`EMP-XXXX`), employment types/statuses, Admin-or-HR reporting manager assignments (`MANAGER` only), and deadlock-free manager demotion/deactivation dependency guards.
- **Role-Scoped Team & Self-Service Profiles:** Managers view unified **My Team** rosters distinguishing `DIRECT_REPORT` vs `PROJECT_MEMBER`; all employees can inspect their profile and update allowed personal details (`fullName`, `email`).
- **Attendance Management & Auto-Absence Scheduler:** Timezone-aware (`Asia/Kolkata`) Check-In / Check-Out punch tracking, automated `PRESENT` / `LATE` / `HALF_DAY` / `ABSENT` classification with fixed 15-minute grace window and immutable schedule snapshots, **Company Holidays**, recurring **Auto-Absent Scheduler** (respecting approved leave `eligibleDates` and weekly offs), **Attendance Correction Requests** workflow, and formula-safe CSV attendance exports.
- **Leave Management:** Leave applications (`CASUAL_LEAVE`, `SICK_LEAVE`, `UNPAID_LEAVE`; `FULL_DAY` / `HALF_DAY`) with overlap prevention at database index level, server-computed `eligibleDates` excluding weekly offs and holidays, hierarchical routing (`EMPLOYEE -> Reporting Manager -> fallback HR/Admin`, `MANAGER -> HR/Admin`, `HR_MANAGER -> Admin`), withdrawal, HR override with `previousDecision` history, and approved leave cancellation.
- **Separated HR Audit Trail:** Security-redacted, persistent `HrAuditLog` covering account provisioning, role/status mutations, reporting manager updates, attendance punches/corrections, holidays/settings, and leave decisions.

### Project Management & Real-Time Collaboration
- **Admin-Only Workstream Governance:** Strict `PUBLIC` and `PRIVATE` project visibility isolation with single active **Primary Project Manager** governance and atomic PM reassignment/demotion.
- **Dual Member Onboarding:** SHA-256 hashed cryptographically random 32-byte invitation tokens (supporting single/multi-use and email restriction) plus race-safe public project join requests.
- **Kanban Task Engine:** 5-column workflow (`BACKLOG`, `TODO`, `IN_PROGRESS`, `TESTING`, `DONE`) with $O(1)$ fractional positioning, per-task optimistic concurrency control (`version`), task comments, and `ActivityLog` stream.
- **Real-Time Communication & Notifications:** Room-scoped Socket.IO architecture delivering live Kanban board updates, project group chats (`PROJECT_GROUP`), strictly private 2-party `ADMIN_PM_DM` threads, and instant user notifications, with immediate socket eviction on project removal and instant socket termination (`disconnectUserSockets`) on user deactivation.

---

## Global Role Model & Access Matrix

| Role | Employee Provisioning & Directory | Attendance & Leave Oversight | Project & Task Scope |
|---|---|---|---|
| **`ADMIN`** | Create/edit all roles (`EMPLOYEE`, `MANAGER`, `HR_MANAGER`); assign roles; reactivate/deactivate | Full attendance records, settings, holidays, CSV export, leave overrides & cancellations (`HR_MANAGER` leave approver) | Create/edit projects, toggle visibility, assign Primary PM, access all project boards & Admin-PM DMs |
| **`HR_MANAGER`** | Create/edit `EMPLOYEE` and `MANAGER`; cannot modify Admins or other HR Managers; cannot escalate roles | Full attendance oversight, settings, holidays, corrections, CSV export, leave overrides/cancellations + Self-service attendance & leave | Excluded from operational Project/Kanban/Chat/Activity navigation; sees only limited public project summaries if queried directly |
| **`MANAGER`** | Read scoped directory (`DIRECT_REPORT` + `PROJECT_MEMBER` of managed projects) | Approve/reject `DIRECT_REPORT` leave requests; view Team Attendance (`GET /api/v1/attendance/team`) + Self-service attendance & leave | Serve as Primary PM on assigned projects; manage Kanban tasks, invitations, join requests, members & Admin-PM DMs |
| **`EMPLOYEE`** | Self-service profile (`/employees/me`) & authorized own detail view only | Self-service check-in/check-out, attendance history, corrections & leave applications | Browse `PUBLIC` projects, request to join, accept invitations, collaborate on Kanban, comments & project group chat |

---

## System Architecture

```mermaid
flowchart TD
    Client["React 18 SPA Frontend (Vite + TypeScript + Tailwind CSS)"]

    subgraph Backend["Node.js / Express Modular Monolith (:5000)"]
        Security["Helmet + CORS Allowlist + Payload Limits + Express Rate Limiters"]
        AuthMW["JWT & MongoDB Live Auth Middleware<br/>(isActive + mustChangePassword Gate)"]
        Routers["REST Routers (/api/v1/auth, employees, attendance, leave, projects, tasks, invitations, join-requests, conversations, notifications)"]
        Services["Domain Controllers & Services<br/>(Zod Validation, Employee & Manager Locks, Leave Duration Engine, Auto-Absent Scheduler)"]
        SocketServer["Socket.IO Server<br/>(Handshake Auth, Room Guards, Eviction & Deactivation Cutoff)"]
    end

    subgraph Database["MongoDB Persistence (19 Collections)"]
        HRMSCols["HRMS Collections<br/>(users, employeeprofiles, attendances, attendancecorrectionrequests,<br/>attendancesettings, companyholidays, leaverequests, hrauditlogs, counters)"]
        PMCols["Project Collections<br/>(projects, projectmemberships, projectinvitations, joinrequests,<br/>tasks, taskcomments, conversations, messages, notifications, activitylogs)"]
    end

    Client -->|HTTPS REST /api/v1| Security --> AuthMW --> Routers --> Services
    Client <-->|WebSocket + Auth Handshake| SocketServer
    Services -->|Broadcast Events / Evict / Disconnect| SocketServer
    Services --> HRMSCols
    Services --> PMCols
    SocketServer -->|Live DB Membership & User Status Verification| Database
```

For full design details, see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`docs/PROJECT_SPEC.md`](docs/PROJECT_SPEC.md).

---

## Project Structure

```text
WorkSpace/
├── package.json                  # Root convenience delegation scripts
├── .gitignore                    # Ignores node_modules, build outputs, .env*, logs, DB files
├── client/                       # React + Vite + TypeScript frontend
│   ├── src/
│   │   ├── components/           # Layout (AppShell, Sidebar, Header), Kanban, Chat, Employees, Projects, UI
│   │   ├── context/              # AuthContext, RouterContext
│   │   ├── lib/                  # API wrappers (api, employeeApi, attendanceApi, leaveApi, projectApi, socket)
│   │   ├── pages/                # Role-aware Dashboard, Attendance, Leave, Employees, Team, Projects, Tasks, Chat
│   │   └── types/                # Frontend TypeScript interfaces
│   ├── .env.example              # Frontend configuration template
│   └── package.json
├── server/                       # Node.js + Express + Socket.IO backend
│   ├── src/
│   │   ├── config/               # Zod env validation, CORS policy, DB & _test isolation guards
│   │   ├── controllers/          # Domain HTTP request controllers
│   │   ├── errors/               # Centralized AppError hierarchy
│   │   ├── middleware/           # Auth/RBAC, rateLimiters, project/task guards, errorHandler
│   │   ├── models/               # 19 Mongoose models + compound & partial unique indexes
│   │   ├── routes/               # Express /api/v1 routers
│   │   ├── scripts/              # seedAdmin, seedDemo, verifyDemo, syncAdminCredentials, migratePhase1
│   │   ├── services/             # attendanceService (scheduler), leaveService, notificationService
│   │   ├── sockets/              # Socket.IO handshake auth, room auth, room eviction & user disconnect
│   │   ├── tests/                # 18 automated integration, security, isolation, concurrency & HRMS suites
│   │   ├── utils/                # attendanceTime, crypto, employeeCode, jwt, managerLock, password, transaction
│   │   └── validations/          # Strict Zod request & query schemas
│   ├── .env.example              # Backend configuration template
│   └── package.json
└── docs/                         # Technical documentation suite
    ├── API_DOCUMENTATION.md      # Complete REST & Socket.IO API contract (HRMS + Projects)
    ├── API_OVERVIEW.md           # High-level REST API quick reference
    ├── ARCHITECTURE.md           # Architecture, concurrency & domain boundaries
    ├── DATABASE_SCHEMA.md        # All 19 MongoDB models & index definitions
    ├── DEMO_DATA_GUIDE.md        # Idempotent demo seeding guide & dataset breakdown
    ├── PHASE1_MIGRATION_GUIDE.md # Upgrade guide from legacy v1 USER schema
    ├── PROJECT_SPEC.md           # Full functional & security specification
    ├── SECURITY.md               # Threat model & implemented security controls
    ├── SETUP_GUIDE.md            # Local setup, configuration & troubleshooting
    └── TESTING.md                # Full test matrix, runners & standalone MongoDB notes
```

> **Note on UI Screenshots:** Binary screenshot assets are intentionally not committed to this repository; there are no broken screenshot image embeds in this README.

---

## Quick Start & Installation

### Prerequisites
- **Node.js** 18+ LTS (20.x LTS or 22.x recommended)
- **npm** 9+ / 10+
- **MongoDB Community / Atlas** 6.0+ running locally on `mongodb://localhost:27017` (standalone or replica set)

### 1. Install Dependencies
```bash
npm run install:all
# Or individually:
cd server && npm install
cd ../client && npm install
```

### 2. Configure Environment Files

**Windows (PowerShell):**
```powershell
Copy-Item server\.env.example server\.env
Copy-Item client\.env.example client\.env
```

**macOS / Linux (Bash):**
```bash
cp server/.env.example server/.env
cp client/.env.example client/.env
```

Ensure `server/.env` sets valid values for `MONGODB_URI`, `MONGODB_TEST_URI` (must end with `_test`), `JWT_SECRET` (minimum 16 chars in development; minimum 32 chars in production), and `CORS_ORIGIN`.

### 3. Bootstrap Admin or Seed Demo Data

To bootstrap an initial Administrator only:
```bash
npm run seed:admin
```

To populate a complete **local development** HRMS + Project dataset (strictly allowed only when `NODE_ENV === 'development'` and `MONGODB_URI` targets database `workspace`):
```bash
npm run seed:demo
npm run verify:demo
```

### 4. Start Development Servers
```bash
# Terminal 1 — Backend API + Socket.IO (http://localhost:5000)
npm run dev:server

# Terminal 2 — Vite React Client (http://localhost:5173)
npm run dev:client
```

---

## Local Demo Dataset Credentials

> [!CAUTION]
> **LOCAL DEVELOPMENT ONLY — DO NOT USE IN PRODUCTION:**  
> All newly seeded demo accounts use the temporary local-only demo password `1234` hashed via `bcryptjs` inside `server/src/scripts/seedDemo.ts` with `mustChangePassword: true`. On first login, users are required to complete the mandatory password change flow (`/change-password`) using a strong password (>= 8 characters, letters, numbers, and symbols). Both `seed:demo` and `verify:demo` strictly require `NODE_ENV === 'development'` and MongoDB database name `workspace`, refusing `production`, `test`, unset/other environments, `workspace_test`, and all other database names. `verify:demo` is strictly read-only.

| Account Name | Email Address | Global Role | Reporting Manager | Seeded Scope | Local Demo Password |
|---|---|---|---|---|---|
| `admin0` | `admin0@gmail.com` | `ADMIN` | — | Organization Admin, project owner, Admin-PM DMs | `1234` |
| `hrmanager0` | `hrmanager0@gmail.com` | `HR_MANAGER` | *None* | HR operations, holiday/correction/leave review | `1234` |
| `manager0` | `manager0@gmail.com` | `MANAGER` | *None* | Primary PM for `NEXUS` (Private) & `AURORA` (Public); RM for `employee0..2` | `1234` |
| `manager1` | `manager1@gmail.com` | `MANAGER` | *None* | Primary PM for `HORIZON` (Public); RM for `employee3..5` | `1234` |
| `employee0..2` | `employee0..2@gmail.com` | `EMPLOYEE` | `manager0` | `NEXUS`, `AURORA` members; tasks, attendance & leave records | `1234` |
| `employee3..5` | `employee3..5@gmail.com` | `EMPLOYEE` | `manager1` | `HORIZON`, `AURORA` members; tasks, attendance & leave records | `1234` |

See [`docs/DEMO_DATA_GUIDE.md`](docs/DEMO_DATA_GUIDE.md) for conflict-handling behavior if your local database already contains pre-existing accounts.

---

## Verification, Builds & Automated Testing

### Typechecks & Production Builds
```bash
# Run TypeScript checks & Vite/tsc production builds for both tiers
npm run typecheck
npm run build
```

### Automated Test Suites (`server/`)
All test scripts enforce `MONGODB_TEST_URI` (`*_test`) database isolation before touching any collection:

```bash
cd server
npm run test                   # Core auth, role model & password baseline
npm run test:hrms-phase1       # Phase 1 & 1.1/1.2 Employee onboarding, RBAC, demotion/TOCTOU locks
npm run test:hrms-phase2       # Phase 2 & 2.1 Directory visibility & anti-oracle protection
npm run test:hrms-phase3       # Phase 3 & 3.1 Attendance punches, grace/half-day, corrections, auto-absent
npm run test:hrms-phase4       # Phase 4 & 4.1 Leave lifecycle, eligibleDates, override & auto-absent integration
npm run test:integration       # Full E2E cross-module workflows (HRMS + Projects + Chat + Socket deactivation)
npm run test:security          # Helmet, CORS, payload size, JWT enforcement & rate limiting
npm run test:isolation         # Test DB naming & production URI protection guards
npm run test:authz             # BOLA & authorization checks
npm run test:validation        # Strict Zod input validation
npm run test:concurrency       # Kanban task optimistic locking (version conflict 409)
npm run test:socket-security   # Socket.IO handshake, room authorization & eviction
npm run test:phase3            # Legacy project creation & visibility suite
npm run test:phase4            # Legacy join request & invitation suite
npm run test:phase5            # Legacy Kanban fractional indexing & task lifecycle suite
npm run test:phase6            # Legacy group chat & Admin-PM DM isolation suite
npm run test:phase7            # Legacy notification & activity audit log suite
npm run test:managers          # Eligible manager listing suite
```

*Note: On standalone MongoDB instances without replica-set transactions, atomic multi-document transaction rollbacks fall back to compensating rollbacks; transaction-specific rollback assertions in `test:phase3` (Test 14) and `test:phase4` (Test 17) are explicitly topology-skipped unless running against a MongoDB replica set.*

For detailed guidance, see [`docs/TESTING.md`](docs/TESTING.md).

---

## Documentation Index

- [`docs/SETUP_GUIDE.md`](docs/SETUP_GUIDE.md) — Environment setup, scripts, standalone vs replica-set MongoDB & troubleshooting
- [`docs/API_DOCUMENTATION.md`](docs/API_DOCUMENTATION.md) — Complete REST & Socket.IO endpoint documentation
- [`docs/DATABASE_SCHEMA.md`](docs/DATABASE_SCHEMA.md) — MongoDB collections, Mongoose schemas & compound indexes
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — System design, concurrency controls & domain separation
- [`docs/SECURITY.md`](docs/SECURITY.md) — Authentication, authorization, anti-oracle protections & audit design
- [`docs/TESTING.md`](docs/TESTING.md) — Automated test suites, isolation guardrails & execution guide
- [`docs/DEMO_DATA_GUIDE.md`](docs/DEMO_DATA_GUIDE.md) — Seeded accounts, project/HRMS datasets & idempotency rules
- [`docs/PROJECT_SPEC.md`](docs/PROJECT_SPEC.md) — Authoritative platform specification
- [`docs/PHASE1_MIGRATION_GUIDE.md`](docs/PHASE1_MIGRATION_GUIDE.md) — Upgrading legacy v1 databases safely
