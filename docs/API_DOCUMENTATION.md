# WorkSpace — Complete REST & Socket.IO API Documentation

This reference documents every implemented HTTP endpoint under `/api/v1` and real-time Socket.IO event in the **WorkSpace** platform (HRMS + Project Management).

---

## 1. General API Conventions

- **Base URL:** `http://localhost:5000/api/v1` (configured via `PORT` in `server/.env`)
- **Authentication Header:**
  ```http
  Authorization: Bearer <JWT_TOKEN>
  ```
- **JSON Content Header:**
  ```http
  Content-Type: application/json
  ```
- **Authentication Gateways:**
  - `authenticateAllowPendingPasswordChange`: Validates JWT, verifies the user exists and `isActive === true`, and allows requests even when `mustChangePassword === true` (used strictly on `/auth/me`, `/users/me`, `/auth/change-password`).
  - `authenticate`: Same live DB verification **plus** rejects `mustChangePassword === true` with `403 PASSWORD_CHANGE_REQUIRED`.
- **Anti-Oracle Protections:** `GET /api/v1/employees/:id` and `GET /api/v1/leave/:id` return `403 FORBIDDEN` consistently for both unauthorized existing IDs and non-existent valid ObjectIds when requested by non-Admin / non-HR accounts (`EMPLOYEE`, `MANAGER`), while returning `404` for `ADMIN` / `HR_MANAGER`.

### Standard Response Envelopes

**Success (`200 OK`, `201 Created`):**
```json
{
  "success": true,
  "data": {},
  "timestamp": "2026-12-03T12:00:00.000Z"
}
```

**Error (`400`, `401`, `403`, `404`, `409`, `413`, `429`, `500`):**
```json
{
  "success": false,
  "error": {
    "code": "ERROR_CODE",
    "message": "Human-readable error description",
    "details": {}
  },
  "timestamp": "2026-12-03T12:00:00.000Z"
}
```

---

## 2. Health & System

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/v1/health` | Public | Returns server uptime and MongoDB connection status (`200` healthy / `503` degraded). |

---

## 3. Authentication & Users (`/auth` & `/users`)

| Method | Endpoint | Middleware / Access | Description |
|---|---|---|---|
| `POST` | `/api/v1/auth/register` | Public (Rate-limited) | Disabled. Returns `403 PUBLIC_REGISTRATION_DISABLED` (closed-tenant provisioning). |
| `POST` | `/api/v1/auth/login` | Public (`loginLimiter`) | Authenticates email & password via bcrypt; blocks inactive users (`403 ACCOUNT_INACTIVE`); returns `{ user, token }`. |
| `GET` | `/api/v1/auth/me` | `authenticateAllowPendingPasswordChange` | Returns current live user profile including `mustChangePassword` flag. |
| `POST` | `/api/v1/auth/change-password` | `changePasswordLimiter` + `authenticateAllowPendingPasswordChange` | Validates `currentPassword` & strong `newPassword`; clears `mustChangePassword = false`; logs `PASSWORD_CHANGED` in `HrAuditLog`. |
| `GET` | `/api/v1/users/me` | `authenticateAllowPendingPasswordChange` | Alias returning current authenticated user profile. |
| `GET` | `/api/v1/users/eligible-managers` | `authenticate` + `ADMIN` only | Lists active `MANAGER` accounts eligible for Primary Project Manager assignment. |

---

## 4. Employee Management, Hierarchy & HR Audit (`/employees`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/v1/employees/me` | Authenticated | Returns caller's user info, `EmployeeProfile` (with employee code & RM), and authorized active project memberships. |
| `PATCH` | `/api/v1/employees/me` | Authenticated | Self-service profile update (`fullName`, `email`). Re-issues fresh JWT on email change; logs `SELF_PROFILE_UPDATED`. |
| `GET` | `/api/v1/employees/my-team` | `MANAGER`, `ADMIN` | Lists team members classified into `DIRECT_REPORT`, `PROJECT_MEMBER`, or `BOTH` with relationship summary counts. |
| `GET` | `/api/v1/employees/audit-logs` | `ADMIN`, `HR_MANAGER` | Paginated `HrAuditLog` feed filterable by `action`, `entityType`, `actorId`, `targetUserId`, `search`. |
| `GET` | `/api/v1/employees` | `ADMIN`, `HR_MANAGER`, `MANAGER` | Searchable, filterable, paginated directory. `ADMIN`/`HR_MANAGER` see all accounts; `MANAGER` sees only scoped direct reports & project members. |
| `POST` | `/api/v1/employees` | `ADMIN`, `HR_MANAGER` | Provisions user (`EMPLOYEE`, `MANAGER`; `ADMIN` may also create `HR_MANAGER`), sets `mustChangePassword: true`, generates `EMP-XXXX` code. |
| `GET` | `/api/v1/employees/:id` | Authenticated (Scoped) | Detailed profile. `ADMIN`/`HR_MANAGER`, self, direct RM, or active project's Primary PM only. Anti-oracle `403` for non-HR/Admin lookups. |
| `PATCH` | `/api/v1/employees/:id` | `ADMIN`, `HR_MANAGER` | Updates profile (`fullName`, `joiningDate`, `employmentType`), `isActive`, `reportingManagerId`, or (`ADMIN` only) `globalRole`. Enforces manager demotion/deactivation dependency lock & terminates active sockets on deactivation. |
| `PATCH` | `/api/v1/employees/:id/reporting-manager` | `ADMIN`, `HR_MANAGER` | Assigns or clears `reportingManagerId` (strictly active `MANAGER`, non-self, lock-coordinated). |

---

## 5. Attendance Management (`/attendance`)

### 5.1 Self-Service & Team Attendance
| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/v1/attendance/me/today` | Authenticated | Returns current date in company timezone (`Asia/Kolkata`), working-day/holiday status, today's record, and allowed punch actions. |
| `GET` | `/api/v1/attendance/me` | Authenticated | Personal attendance history & summary stats filtered by `month` (`YYYY-MM`), date range, or `status`. |
| `POST` | `/api/v1/attendance/check-in` | Authenticated | Server-timestamped daily Check-In on working non-holiday days. Prevents duplicates and future/invalid states. |
| `POST` | `/api/v1/attendance/check-out` | Authenticated | Server-timestamped daily Check-Out; computes working duration, `LATE` (> 15m grace), `HALF_DAY` (< 50% shift), or `PRESENT`. |
| `GET` | `/api/v1/attendance/team` | `MANAGER`, `ADMIN` | Direct-report (`reportingManagerId`) attendance records and summary for the caller's team. |

### 5.2 Settings, Holidays, Reconciliation & Admin Oversight
| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/v1/attendance/settings` | Authenticated | Returns singleton `DEFAULT` attendance settings (`timezone`, `officeStartTime`, `officeEndTime`, immutable 15m grace, `workingDays`). |
| `PUT` / `PATCH` | `/api/v1/attendance/settings` | `ADMIN`, `HR_MANAGER` | Updates office timings, IANA timezone, or working days schedule; writes `ATTENDANCE_SETTINGS_UPDATED` audit entry. |
| `GET` | `/api/v1/attendance/holidays` | Authenticated | Lists configured `CompanyHoliday` dates. |
| `POST` | `/api/v1/attendance/holidays` | `ADMIN`, `HR_MANAGER` | Creates a company holiday (`date` `YYYY-MM-DD`, `name`, optional `description`). |
| `PATCH` | `/api/v1/attendance/holidays/:id` | `ADMIN`, `HR_MANAGER` | Updates an existing company holiday. |
| `DELETE` | `/api/v1/attendance/holidays/:id` | `ADMIN`, `HR_MANAGER` | Deletes a company holiday. |
| `POST` | `/api/v1/attendance/reconcile-absent` | `ADMIN`, `HR_MANAGER` | Manually triggers safe idempotent `ABSENT` marking for a target working date (excluding approved leaves matching `eligibleDates`). |
| `GET` | `/api/v1/attendance/reports` | `ADMIN`, `HR_MANAGER` | Aggregated organization attendance report with per-employee totals & period filters. |
| `GET` | `/api/v1/attendance/reports/export` | `ADMIN`, `HR_MANAGER` | Formula-injection-safe CSV download (`Content-Type: text/csv`) of filtered attendance metrics. |
| `GET` | `/api/v1/attendance` | `ADMIN`, `HR_MANAGER` | Paginated organization attendance records (`date`, `month`, `startDate`/`endDate`, `employeeId`, `status`, `incompleteOnly`, `search`). |
| `POST` | `/api/v1/attendance` | `ADMIN`, `HR_MANAGER` | Creates an HR manual attendance record (`source: 'HR_MANUAL'`). |
| `GET` | `/api/v1/attendance/:id` | `ADMIN`, `HR_MANAGER` | Fetches a single attendance record. |
| `PATCH` | `/api/v1/attendance/:id` | `ADMIN`, `HR_MANAGER` | Manually edits attendance timestamps, status, or remarks; logs `ATTENDANCE_MANUAL_UPDATED`. |

### 5.3 Attendance Correction Requests
| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/v1/attendance/corrections/me` | Authenticated | Lists caller's submitted correction requests (`PENDING`, `APPROVED`, `REJECTED`). |
| `POST` | `/api/v1/attendance/corrections` | Authenticated | Submits correction request (`MISSED_CHECK_IN`, `MISSED_CHECK_OUT`, `WRONG_TIMESTAMPS`, `MISSING_RECORD`). |
| `GET` | `/api/v1/attendance/corrections` | `ADMIN`, `HR_MANAGER` | Lists organization correction queue with status/date/employee filters. |
| `PATCH` | `/api/v1/attendance/corrections/:id/review` | `ADMIN`, `HR_MANAGER` | Approves or rejects a `PENDING` correction request; approval recalculates attendance metrics atomically. |

---

## 6. Leave Management (`/leave`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/v1/leave/me` | Authenticated | Lists caller's personal leave requests and status history (`EMPLOYEE`, `MANAGER`, `HR_MANAGER`). |
| `POST` | `/api/v1/leave` | Non-Admin Authenticated | Submits leave (`CASUAL_LEAVE`, `SICK_LEAVE`, `UNPAID_LEAVE`; `FULL_DAY` or `HALF_DAY`). Computes `eligibleDates` excluding weekly offs & holidays, prevents overlap atomically (`isActiveOverlap`), and routes approver cleanly (`ADMIN_LEAVE_NOT_SUPPORTED` for `ADMIN`). |
| `GET` | `/api/v1/leave/pending` | `ADMIN`, `HR_MANAGER`, `MANAGER` | Returns pending approval queue scoped to caller (`MANAGER`: direct reports; `HR_MANAGER`: HR-routed & unmapped leaves; `ADMIN`: org/HR leave queue). |
| `GET` | `/api/v1/leave` | `ADMIN`, `HR_MANAGER`, `MANAGER` | Filterable leave ledger (`ADMIN`/`HR_MANAGER`: organization-wide; `MANAGER`: direct reports only). |
| `GET` | `/api/v1/leave/:id` | Authenticated (Scoped) | Returns single leave details to applicant, assigned approver, current direct RM, or `ADMIN`/`HR_MANAGER` (anti-oracle `403` for unauthorized non-HR/Admin lookups). |
| `POST` | `/api/v1/leave/:id/approve` | Assigned RM, `HR_MANAGER` (scoped), or `ADMIN` | Approves a `PENDING` leave request; cannot self-approve. |
| `POST` | `/api/v1/leave/:id/reject` | Assigned RM, `HR_MANAGER` (scoped), or `ADMIN` | Rejects a `PENDING` leave request with `rejectionReason`; clears `isActiveOverlap`. |
| `POST` | `/api/v1/leave/:id/override` | `ADMIN`, `HR_MANAGER` | Overrides an `APPROVED` or `REJECTED` decision with `overrideReason`, preserving `previousDecision` history. (`HR_MANAGER` cannot override own leave). |
| `POST` | `/api/v1/leave/:id/withdraw` | Applicant Only | Applicant withdraws their own `PENDING` request; clears `isActiveOverlap`. |
| `POST` | `/api/v1/leave/:id/cancel` | `ADMIN`, `HR_MANAGER` | Cancels an `APPROVED` leave with `cancellationReason`; clears `isActiveOverlap` so attendance auto-absence applies again (`HR_MANAGER` cannot self-cancel). |

---

## 7. Projects, Memberships, Invitations & Join Requests

### 7.1 Projects (`/projects`)
| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/v1/projects` | Authenticated | Lists projects (`ADMIN`: all; active members/PM: full project details; non-members: limited metadata of `PUBLIC` active projects). |
| `POST` | `/api/v1/projects` | `ADMIN` only | Creates a project (defaults `PRIVATE`), designates an active `MANAGER` as `primaryManagerId`, initializes group chat & activity log. |
| `GET` | `/api/v1/projects/:id` | Authenticated | Detailed view for Admin/PM/Member; public metadata for non-members on `PUBLIC`; `404` on `PRIVATE` non-members. |
| `PATCH` | `/api/v1/projects/:id` | `ADMIN` only | Updates allowlisted metadata (`name`, `description`). |
| `PATCH` | `/api/v1/projects/:id/visibility` | `ADMIN` only | Toggles `PUBLIC` / `PRIVATE` visibility. |
| `PATCH` | `/api/v1/projects/:id/primary-manager` | `ADMIN` only | Atomically replaces Primary PM (`MANAGER` only) and demotes outgoing PM to active `MEMBER` (or revokes if inactive). |
| `GET` | `/api/v1/projects/:id/members` | Project Access | Lists active members of the project. |
| `DELETE` | `/api/v1/projects/:id/members/:userId` | `ADMIN` or Project Primary PM | Revokes project membership, evicts user from `PROJECT_GROUP` chat & Socket.IO rooms. |
| `GET` | `/api/v1/projects/:id/activity` | Project Access | Paginated project `ActivityLog` stream (`/activity-logs` alias also mounted). |

### 7.2 Invitations (`/invitations`)
| Method | Endpoint | Access | Description |
|---|---|---|---|
| `POST` | `/api/v1/invitations` | `ADMIN` or Project Primary PM (`invitationLimiter`) | Creates 32-byte crypto invite token (persists SHA-256 `tokenHash` only); optionally notifies target registered email. |
| `POST` | `/api/v1/invitations/accept` | Authenticated (`invitationLimiter`) | Validates token hash, expiry, `usedCount < maxUses`, and `invitedEmail` match; atomically grants active membership & group chat access. |

### 7.3 Join Requests (`/projects/:id/join-requests` & `/join-requests`)
| Method | Endpoint | Access | Description |
|---|---|---|---|
| `POST` | `/api/v1/projects/:id/join-requests` | Non-Member Authenticated | Submits join request for a `PUBLIC` active project; notifies Primary PM. |
| `GET` | `/api/v1/projects/:id/join-requests` | `ADMIN` or Project Primary PM | Lists `PENDING` / historical join requests for a project. |
| `PATCH` | `/api/v1/join-requests/:id/approve` | `ADMIN` or Project Primary PM | Atomically transitions `PENDING -> APPROVED`, creates membership, adds to group chat, notifies requester. |
| `PATCH` | `/api/v1/join-requests/:id/reject` | `ADMIN` or Project Primary PM | Atomically rejects `PENDING` join request with optional reason, notifies requester. |

---

## 8. Kanban Tasks & Comments (`/projects/:id/tasks` & `/tasks`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/v1/projects/:id/tasks` | Project Access | Returns sorted project tasks grouped/ordered by `status` and fractional `position`. |
| `POST` | `/api/v1/projects/:id/tasks` | `ADMIN` or Project Primary PM | Creates task (`BACKLOG`, `TODO`, `IN_PROGRESS`, `TESTING`, `DONE`; `LOW`, `MEDIUM`, `HIGH`, `URGENT`); validates assignee holds active project membership. |
| `GET` | `/api/v1/tasks/:id` | Project Access (`requireTaskAccess`) | Returns single task details. |
| `PATCH` | `/api/v1/tasks/:id` | `ADMIN` or Project Primary PM (`requireTaskProjectManager`) | Edits task title, description, priority, assignee, or due date using `version` Optimistic Concurrency Control (`409` on mismatch). |
| `PATCH` | `/api/v1/tasks/:id/status` | `ADMIN`, Project Primary PM, or Assigned Member | Moves task across Kanban columns & computes $O(1)$ fractional `position` using OCC `version`; emits `task:moved` broadcast. |
| `DELETE` | `/api/v1/tasks/:id` | `ADMIN` or Project Primary PM | Deletes task and broadcasts `task:deleted`. |
| `GET` | `/api/v1/tasks/:id/comments` | Project Access | Lists task comments chronologically. |
| `POST` | `/api/v1/tasks/:id/comments` | Project Access | Adds comment to task and logs `COMMENT_ADDED` in project `ActivityLog`. |

---

## 9. Real-Time Chat (`/conversations`) & Notifications (`/notifications`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/v1/conversations/project/:projectId` | Active Project Access | Fetches or initializes `PROJECT_GROUP` conversation for authorized members. |
| `GET` | `/api/v1/conversations/admin-pm/:managerId` | `ADMIN` or Active Primary PM | Initializes private 2-party `ADMIN_PM_DM` conversation (`participants.length === 2`). |
| `GET` | `/api/v1/conversations/:id/messages` | Verified Conversation Participant | Cursor/page message history for conversation; updates `readBy`. |
| `POST` | `/api/v1/conversations/:id/messages` | Verified Conversation Participant | Persists message to MongoDB first, then broadcasts `message:received` over Socket.IO. |
| `GET` | `/api/v1/notifications` | Authenticated | Returns paginated notifications (`isRead` filter supported). |
| `GET` | `/api/v1/notifications/unread-count` | Authenticated | Returns live unread notification count. |
| `PATCH` | `/api/v1/notifications/:id/read` | Recipient Only | Marks notification as read. |
| `PATCH` | `/api/v1/notifications/read-all` | Authenticated | Marks all caller's notifications as read. |

---

## 10. Real-Time Socket.IO Events

- **Handshake Auth:** Client supplies Bearer JWT in `socket.handshake.auth.token` or `Authorization` header. Handshake re-verifies user against MongoDB (`isActive === true` and `mustChangePassword === false`).
- **Auto-Joined Private Room:** `user:{userId}` for `notification:received` pushes.
- **Client -> Server Events:**
  - `join:project` (`{ projectId }`) — Verifies active user & active project membership/PM/Admin before joining `project:{projectId}`.
  - `leave:project` (`{ projectId }`)
  - `join:conversation` (`{ conversationId }`) — Verifies `PROJECT_GROUP` membership or strict 2-party `ADMIN_PM_DM` participation.
  - `leave:conversation` (`{ conversationId }`)
  - `message:send` (`{ conversationId, content }`) — Re-validates DB authorization, saves `Message`, emits `message:received`.
- **Server -> Client Broadcasts:**
  - `task:created`, `task:updated`, `task:moved`, `task:deleted`, `board:rebalanced` (to `project:{projectId}`)
  - `message:received` (to `conversation:{conversationId}`)
  - `notification:received` (to `user:{userId}`)
  - `project:evicted` (sent upon project membership revocation after leaving project/conversation rooms)
  - `account:deactivated` (sent immediately prior to forced `socket.disconnect(true)` when Admin/HR deactivates a user)
