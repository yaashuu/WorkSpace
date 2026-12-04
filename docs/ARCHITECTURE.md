# WorkSpace — System Architecture & Engineering Design

WorkSpace is built as a **single-tenant modular monolith** pairing an express REST + Socket.IO backend with a decoupled React TypeScript SPA frontend.

---

## 1. Unified Platform Architecture

```mermaid
flowchart TD
    SPA["React 18 SPA (Vite + TypeScript + Tailwind CSS)<br/>Role-Aware UI & Real-Time Listeners"]

    subgraph Server["Node.js / Express Server (:5000)"]
        Security["Helmet Security Headers + CORS Origin Policy + Body Limit + Tiered Rate Limiters"]
        AuthGate["Live DB Auth Middleware<br/>(JWT Verification + isActive + mustChangePassword Gate)"]
        Routers["REST Domain Routers (/api/v1/*)<br/>Auth, Users, Employees, Attendance, Leave, Projects, Invites, JoinRequests, Tasks, Chat, Notifications"]
        Controllers["Controllers & Domain Services<br/>(Zod Validation, Employee Locks, Leave Duration Calculator, CSV Sanitizer)"]
        Scheduler["Background Auto-Absent Scheduler<br/>(5-min Tick in Asia/Kolkata, Holiday & Leave eligibleDates Aware)"]
        SocketHub["Socket.IO Server<br/>(DB-Verified Handshake, Room Scoping, Immediate Eviction & Deactivation Disconnect)"]
    end

    subgraph Persistence["MongoDB Tier (19 Collections)"]
        Tx["Adaptive Transaction Manager<br/>(ACID Session on Replica Sets / Compensating Rollback on Standalone)"]
        Mongo[(MongoDB Database)]
    end

    SPA -->|HTTPS REST /api/v1| Security --> AuthGate --> Routers --> Controllers
    SPA <-->|WebSocket Transport| SocketHub
    Controllers --> Tx --> Mongo
    Controllers -->|Emit Task/Chat/Notif Events or Disconnect Deactivated Users| SocketHub
    Scheduler -->|Scheduled Idempotent Upsert| Mongo
    SocketHub -->|Live Auth & Membership Queries| Mongo
```

---

## 2. Backend Module Layout (`server/src/`)

```text
server/src/
├── config/          # Zod env validation, CORS allowlist, MongoDB & *_test isolation guards
├── controllers/     # HTTP handlers (auth, user, employee, attendance, leave, project, invitation, joinRequest, membership, task, comment, conversation, notification, activity)
├── errors/          # Typed AppError classes & structured error codes
├── middleware/      # auth (authenticate, authenticateAllowPendingPasswordChange, requireRoles, requireAdmin, requireAdminOrHrManager), projectAuth, rateLimiter, errorHandler, notFoundHandler
├── models/          # 19 Mongoose models spanning HRMS and Project Management
├── routes/          # 12 domain routers mounted at /api/v1
├── scripts/         # seedAdmin, seedDemo, verifyDemo, syncAdminCredentials, migratePhase1
├── services/        # attendanceService (auto-absent scheduler, summaries), leaveService (duration & overlap rules), notificationService
├── sockets/         # Socket.IO handshake verification, project/conversation room guards, ejectUserFromRooms & disconnectUserSockets
├── tests/           # 18 automated test scripts
├── utils/           # attendanceTime, attendanceExport, crypto, employeeCode, fractionalIndex, jwt, managerLock, password, transaction
└── validations/     # Strict .strict() Zod input & query schemas
```

---

## 3. Frontend Module Layout (`client/src/`)

```text
client/src/
├── components/
│   ├── chat/        # Real-time conversation threads & composer
│   ├── employees/   # Provisioning modals, edit employee & reporting-manager controls
│   ├── kanban/      # Drag-and-drop 5-column Kanban board, task modal, comment thread
│   ├── layout/      # AppShell, role-scoped Sidebar, notification Header
│   ├── projects/    # Project creation, invitation links, members, join requests
│   └── ui/          # Shared design primitives (Button, Card, Badge, Modal, ConfirmDialog, Spinner, Toast)
├── context/         # AuthContext, RouterContext (history pushState + query parsing)
├── lib/             # api.ts wrapper + domain clients (employeeApi, attendanceApi, leaveApi, projectApi, taskApi, chatApi, notificationApi, socket)
├── pages/           # Role-tailored pages (Dashboard, Employees, EmployeeDetails, Team, MyProfile, AttendanceAdmin, TeamAttendance, MyAttendance, Leave, Projects, ProjectDetails, Tasks, Chat, Notifications, Activity, ChangePassword, Login, Landing, InviteAcceptance)
└── types/           # Strict domain TypeScript definitions
```

---

## 4. Key Architectural Design Choices

1. **Strict Audit Domain Separation:**
   - Project actions (`PROJECT_CREATED`, `TASK_MOVED`, `COMMENT_ADDED`, etc.) reside strictly in `ActivityLog` scoped by `projectId`.
   - HRMS events (`EMPLOYEE_ACCOUNT_CREATED`, `USER_ROLE_CHANGED`, `USER_DEACTIVATED`, `REPORTING_MANAGER_*`, `ATTENDANCE_*`, `LEAVE_*`, `PASSWORD_CHANGED`) reside strictly in `HrAuditLog`, preventing cross-domain leakage and protecting non-member privacy.
2. **Deadlock-Free Manager Concurrency Guard (`withManagerLock` + `managerAssignmentVersion`):**
   - Prevents TOCTOU races when assigning/replacing a `MANAGER` as Reporting Manager or Primary Project Manager concurrently with manager demotion or deactivation.
3. **Standalone vs Replica Set Transaction Support:**
   - `withTransaction` probes MongoDB topology; uses native Mongoose client sessions on replica sets and application-level compensating rollbacks on standalone instances.
4. **Timezone Consistency (`Asia/Kolkata`):**
   - Attendance windows (`officeStartTime`, `officeEndTime`), daily uniqueness keys (`YYYY-MM-DD`), leave eligibility dates, and client date-picker defaults operate consistently in company timezone (`Asia/Kolkata`).
5. **Approved Leave -> Auto-Absent Integration:**
   - The attendance auto-absent scheduler checks `LeaveRequest` with `{ status: 'APPROVED', eligibleDates: targetDate }`, ensuring excluded holidays/weekly offs or withdrawn/cancelled leaves do not wrongly suppress absent marking.
