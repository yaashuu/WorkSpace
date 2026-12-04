# WorkSpace — Database Schema & Data Models Reference

WorkSpace uses **MongoDB** with **19 Mongoose models** spanning HRMS personnel, attendance, leave, audit logging, and real-time project collaboration.

---

## 1. Entity-Relationship Overview

```mermaid
erDiagram
    User ||--o| EmployeeProfile : "has_hr_profile"
    User ||--o{ EmployeeProfile : "reportingManagerId"
    User ||--o{ Attendance : "punches_daily"
    User ||--o{ AttendanceCorrectionRequest : "requests"
    Attendance ||--o{ AttendanceCorrectionRequest : "attendanceId"
    User ||--o{ LeaveRequest : "applies_for"
    User ||--o{ HrAuditLog : "actor_or_target"
    User ||--o{ Project : "createdBy / primaryManagerId"
    User ||--o{ ProjectMembership : "holds_membership"
    Project ||--o{ ProjectMembership : "has_members"
    Project ||--o{ ProjectInvitation : "has_invitations"
    User ||--o{ JoinRequest : "submits"
    Project ||--o{ JoinRequest : "target_project"
    Project ||--o{ Task : "contains"
    Task ||--o{ TaskComment : "has_comments"
    Project ||--o| Conversation : "group_chat"
    Conversation ||--o{ Message : "contains"
    User ||--o{ Notification : "recipientId"
    Project ||--o{ ActivityLog : "project_audit"
```

---

## 2. Core Identity & HRMS Collections

### 2.1 `User` (`users`)
Stores authentication identity, global RBAC role, security reset state, and manager assignment guard counter.
- **Fields:** `email` (unique, lowercased), `passwordHash` (bcrypt cost 12, stripped from `toJSON`), `fullName`, `avatarUrl`, `globalRole` (`'ADMIN' | 'HR_MANAGER' | 'MANAGER' | 'EMPLOYEE'`, default `'EMPLOYEE'`), `isActive` (`true`), `mustChangePassword` (`false`), `managerAssignmentVersion` (`0`, optimistic concurrency guard for manager demotion/assignment), `createdAt`, `updatedAt`.
- **Indexes:** `{ email: 1 }` (unique), `{ globalRole: 1 }`.

### 2.2 `EmployeeProfile` (`employeeprofiles`)
Stores organizational HR attributes for non-Admin employees (`EMPLOYEE`, `MANAGER`, `HR_MANAGER`).
- **Fields:** `userId` (`ObjectId` ref `User`, unique), `employeeCode` (unique, immutable `EMP-XXXX`), `reportingManagerId` (`ObjectId | null` ref `User`), `joiningDate` (`Date | null`), `employmentStatus` (`'ACTIVE' | 'INACTIVE'`), `employmentType` (`'FULL_TIME' | 'PART_TIME' | 'CONTRACT' | 'INTERN'`), timestamps.
- **Indexes:** `{ userId: 1 }` (unique), `{ employeeCode: 1 }` (unique), `{ reportingManagerId: 1 }`, `{ employmentStatus: 1 }`.

### 2.3 `Counter` (`counters`)
Atomic sequence generator (`_id: 'employeeCode'`, `seq: Number`) ensuring collision-free `EMP-XXXX` IDs.

### 2.4 `AttendanceSettings` (`attendancesettings`)
Singleton configuration document (`key: 'DEFAULT'`).
- **Fields:** `key` (`'DEFAULT'`, unique), `timezone` (default `'Asia/Kolkata'`), `officeStartTime` (`'09:30'`), `officeEndTime` (`'18:30'`), `gracePeriodMinutes` (`15`, immutable), `scheduledDurationMinutes` (`540`), `workingDays` (`[1, 2, 3, 4, 5]`), `updatedBy`.

### 2.5 `CompanyHoliday` (`companyholidays`)
Configured organization-wide holidays excluded from working day calculations & leave counting.
- **Fields:** `date` (`YYYY-MM-DD`, unique), `name`, `description`, `createdBy`, `updatedBy`, timestamps.

### 2.6 `Attendance` (`attendances`)
Daily punch and calculated attendance status per employee with immutable schedule snapshot.
- **Fields:** `employeeId` (ref `User`), `attendanceDate` (`YYYY-MM-DD`), `checkInTime`, `checkOutTime`, `workingDurationMinutes`, `status` (`'PRESENT' | 'LATE' | 'HALF_DAY' | 'ABSENT'`), `isLate`, `isHalfDay`, `isIncomplete`, `source` (`'SELF_SERVICE' | 'AUTO_ABSENT' | 'CORRECTION_REQUEST' | 'HR_MANUAL'`), `isManuallyCorrected`, `manualRemarks`, `correctedBy`, `correctedAt`, `scheduleSnapshot`.
- **Indexes:** `{ employeeId: 1, attendanceDate: 1 }` (unique compound index preventing duplicate punches per day).

### 2.7 `AttendanceCorrectionRequest` (`attendancecorrectionrequests`)
Employee workflow requesting timestamp/record corrections reviewed by Admin/HR.
- **Fields:** `employeeId`, `attendanceId`, `attendanceDate` (`YYYY-MM-DD`), `requestType` (`'MISSED_CHECK_IN' | 'MISSED_CHECK_OUT' | 'WRONG_TIMESTAMPS' | 'MISSING_RECORD'`), `requestedCheckInTime`, `requestedCheckOutTime`, `reason`, `status` (`'PENDING' | 'APPROVED' | 'REJECTED'`), `reviewedBy`, `reviewedAt`, `reviewRemarks`.

### 2.8 `LeaveRequest` (`leaverequests`)
Tracks employee leave requests, exact eligible working dates, approver routing, and override history.
- **Fields:** `employeeId`, `applicantRole` (`'EMPLOYEE' | 'MANAGER' | 'HR_MANAGER'`), `leaveType` (`'CASUAL_LEAVE' | 'SICK_LEAVE' | 'UNPAID_LEAVE'`), `startDate`, `endDate`, `durationType` (`'FULL_DAY' | 'HALF_DAY'`), `totalLeaveDays` (min `0.5`), `eligibleDates` (`string[]`, excludes weekly offs & holidays), `scheduleSnapshot`, `reason`, `status` (`'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'WITHDRAWN'`), `isActiveOverlap` (`true` for `PENDING`/`APPROVED`, stripped in JSON), `assignedApproverId`, `assignedApproverRole` (`'MANAGER' | 'HR_MANAGER' | 'ADMIN'`), `decidedByRole`, `approvedBy`, `approvedAt`, `rejectedBy`, `rejectedAt`, `rejectionReason`, `overriddenBy`, `overriddenAt`, `overrideReason`, `previousDecision`, `cancelledBy`, `cancelledAt`, `cancellationReason`, `withdrawnAt`.
- **Indexes:**
  - `{ employeeId: 1, eligibleDates: 1 }` (**Unique Partial Index** `{ partialFilterExpression: { isActiveOverlap: true } }` preventing duplicate overlapping active/pending leave requests atomically)
  - `{ status: 1, eligibleDates: 1 }` (Fast lookup for attendance auto-absence scheduler)
  - `{ assignedApproverId: 1, status: 1, createdAt: -1 }`, `{ employeeId: 1, status: 1, startDate: 1, endDate: 1 }`, `{ employeeId: 1, createdAt: -1 }`.

### 2.9 `HrAuditLog` (`hrauditlogs`)
Domain-isolated HR audit stream storing **only** HRMS security, personnel, attendance, and leave actions (passwords and tokens never stored).
- **Fields:** `actorId`, `targetUserId`, `action` (28 defined `HR_AUDIT_ACTIONS`), `entityType` (`'USER' | 'EMPLOYEE_PROFILE' | 'ATTENDANCE' | 'ATTENDANCE_CORRECTION' | 'ATTENDANCE_SETTINGS' | 'COMPANY_HOLIDAY' | 'LEAVE_REQUEST'`), `entityId`, `metadata`, `createdAt`.

---

## 3. Project Management & Real-Time Collections

### 3.1 `Project` (`projects`)
- **Fields:** `name`, `key` (unique uppercase), `description`, `visibility` (`'PUBLIC' | 'PRIVATE'`, default `'PRIVATE'`), `status` (`'ACTIVE' | 'ARCHIVED'`), `createdBy`, `primaryManagerId`.
- **Indexes:** `{ key: 1 }` (unique), `{ primaryManagerId: 1 }`, `{ visibility: 1, status: 1 }`.

### 3.2 `ProjectMembership` (`projectmemberships`)
- **Fields:** `projectId`, `userId`, `role` (`'MEMBER'`), `status` (`'ACTIVE' | 'REVOKED'`), `joinedAt`.
- **Indexes:** `{ projectId: 1, userId: 1 }` (unique), `{ userId: 1, status: 1 }`.

### 3.3 `ProjectInvitation` (`projectinvitations`)
- **Fields:** `projectId`, `tokenHash` (SHA-256 hash of 32-byte crypto random token, unique), `invitedEmail`, `invitedBy`, `expiresAt`, `maxUses`, `usedCount`, `usedBy`, `status` (`'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED'`).

### 3.4 `JoinRequest` (`joinrequests`)
- **Fields:** `projectId`, `userId`, `status` (`'PENDING' | 'APPROVED' | 'REJECTED'`), `reviewedBy`, `reviewedAt`, `rejectionReason`.
- **Indexes:** `{ projectId: 1, userId: 1, status: 1 }`, `{ projectId: 1, status: 1 }`.

### 3.5 `Task` (`tasks`)
- **Fields:** `projectId`, `title`, `description`, `status` (`'BACKLOG' | 'TODO' | 'IN_PROGRESS' | 'TESTING' | 'DONE'`), `priority` (`'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT'`), `assigneeId`, `creatorId`, `dueDate`, `position` (fractional floating ordering), `version` (OCC integer counter).
- **Indexes:** `{ projectId: 1, status: 1, position: 1 }`, `{ assigneeId: 1 }`.

### 3.6 `TaskComment` (`taskcomments`)
- **Fields:** `taskId`, `projectId`, `authorId`, `content` (max 2000), timestamps.

### 3.7 `Conversation` (`conversations`) & `Message` (`messages`)
- **Conversation:** `type` (`'PROJECT_GROUP' | 'ADMIN_PM_DM'`), `projectId`, `participants` (strictly 2 for `ADMIN_PM_DM`), `lastMessageAt`.
- **Message:** `conversationId`, `senderId`, `content` (max 5000), `readBy` (`[{ userId, readAt }]`), timestamps.

### 3.8 `Notification` (`notifications`)
- **Fields:** `recipientId`, `type` (`'TASK_ASSIGNED' | 'TASK_STATUS_CHANGED' | 'JOIN_REQUEST_CREATED' | 'JOIN_REQUEST_RESOLVED' | 'INVITATION_RECEIVED'`), `title`, `body`, `link`, `isRead`.

### 3.9 `ActivityLog` (`activitylogs`)
Project-domain audit feed strictly separated from `HrAuditLog`.
- **Fields:** `projectId`, `actorId`, `action`, `entityType` (`'PROJECT' | 'TASK' | 'MEMBERSHIP' | 'INVITATION'`), `entityId`, `metadata`, `createdAt`.
