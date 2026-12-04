# WorkSpace — REST API Overview (Quick Index)

For full request/response contracts, middleware details, anti-oracle behavior, and Socket.IO event schemas across all **HRMS** and **Project Management** modules, see [`API_DOCUMENTATION.md`](API_DOCUMENTATION.md).

---

## Base Configuration

- **Base URL:** `http://localhost:5000/api/v1`
- **Auth:** `Authorization: Bearer <JWT>`
- **Response Format:** Unified `{ success: true, data, timestamp }` and `{ success: false, error: { code, message, details? }, timestamp }`.

## Domain Router Summary

| Mount Prefix | Purpose | Primary Roles |
|---|---|---|
| `/api/v1/health` | Service & MongoDB health check | Public |
| `/api/v1/auth` | Login, session validation (`/me`), forced/voluntary password change (`/change-password`); registration closed (`403`) | Public / Authenticated |
| `/api/v1/users` | Current profile alias (`/me`), active eligible project managers (`/eligible-managers`) | Authenticated / `ADMIN` |
| `/api/v1/employees` | Employee provisioning, directory, reporting managers, self-service profile, My Team roster, `HrAuditLog` | `ADMIN`, `HR_MANAGER`, `MANAGER`, `EMPLOYEE` |
| `/api/v1/attendance` | Punch check-in/check-out, personal/team/org attendance, settings, holidays, auto-absent reconciliation, corrections, reports & CSV export | `ADMIN`, `HR_MANAGER`, `MANAGER`, `EMPLOYEE` |
| `/api/v1/leave` | Leave submission (`eligibleDates`), RM/HR/Admin pending queues, approve, reject, withdraw, HR override & cancel | `ADMIN`, `HR_MANAGER`, `MANAGER`, `EMPLOYEE` |
| `/api/v1/projects` | Project CRUD, visibility, Primary PM reassignment, memberships, join requests, tasks, activity feed | `ADMIN`, `MANAGER`, `EMPLOYEE` |
| `/api/v1/invitations` | Cryptographic token generation (`POST /`) and unified acceptance (`POST /accept`) | `ADMIN` / Primary PM / Authenticated |
| `/api/v1/join-requests` | Approve (`PATCH /:id/approve`) or reject (`PATCH /:id/reject`) public project join requests | `ADMIN` / Primary PM |
| `/api/v1/tasks` | Task details, OCC updates/moves, deletion, task comments | Project Access / Primary PM / Assignee |
| `/api/v1/conversations` | Project group chat initialization, isolated 2-party Admin-PM DMs, message history & sending | Authorized Participants |
| `/api/v1/notifications` | Alert listing, unread counter, mark single/all as read | Authenticated Recipient |
