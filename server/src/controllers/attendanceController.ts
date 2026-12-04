import { Request, Response, NextFunction } from 'express';
import { isValidObjectId, Types } from 'mongoose';
import {
  Attendance,
  toAttendanceResponse,
} from '../models/Attendance';
import {
  AttendanceSettings,
  toAttendanceSettingsResponse,
} from '../models/AttendanceSettings';
import {
  CompanyHoliday,
  toCompanyHolidayResponse,
} from '../models/CompanyHoliday';
import {
  AttendanceCorrectionRequest,
  toCorrectionRequestResponse,
} from '../models/AttendanceCorrectionRequest';
import { EmployeeProfile } from '../models/EmployeeProfile';
import { HrAuditLog } from '../models/HrAuditLog';
import { User } from '../models/User';
import { AppError } from '../errors/AppError';
import {
  emptyAttendancePunchSchema,
  updateAttendanceSettingsSchema,
  createHolidaySchema,
  updateHolidaySchema,
  submitCorrectionSchema,
  reviewCorrectionSchema,
  createManualAttendanceSchema,
  updateManualAttendanceSchema,
  reconcileAbsentSchema,
  myAttendanceQuerySchema,
  myCorrectionsQuerySchema,
  adminCorrectionsQuerySchema,
  attendanceListQuerySchema,
  attendanceReportQuerySchema,
  attendanceExportQuerySchema,
} from '../validations/attendance';
import {
  calculateAttendanceMetrics,
  formatDurationMinutes,
  formatTimestampInTimezone,
  getDefaultExportMonth,
  getLocalDateParts,
  getLocalDateString,
  parseHHmmToMinutes,
} from '../utils/attendanceTime';
import { buildCsvBuffer, buildXlsxBuffer } from '../utils/attendanceExport';
import { withTransaction, checkTransactionSupport } from '../utils/transaction';
import { withManagerLock } from '../utils/managerLock';
import {
  computeAttendanceSummary,
  getOrCreateAttendanceSettings,
  parseTimeOnAttendanceDate,
  queryAttendanceWithSummary,
  runAutoAbsentMarking,
  toScheduleSnapshot,
} from '../services/attendanceService';

/**
 * Prevents parameter tampering (e.g. ?employeeId=otherUser) on self-service endpoints.
 */
const assertSelfServiceOwnership = (req: Request, actorId: Types.ObjectId): void => {
  const param = req.query.employeeId;
  if (param === undefined) return;

  const values = Array.isArray(param) ? param : [param];
  const actorStr = actorId.toString();
  for (const val of values) {
    if (typeof val !== 'string' || (val.trim().length > 0 && val !== actorStr)) {
      throw new AppError(
        'You can only access your own self-service attendance records',
        403,
        'FORBIDDEN'
      );
    }
  }
};

const fetchEmployeeCodeMap = async (userIds: Types.ObjectId[]): Promise<Map<string, string>> => {
  if (userIds.length === 0) return new Map();
  const profiles = await EmployeeProfile.find({ userId: { $in: userIds } })
    .select('userId employeeCode')
    .lean();
  const map = new Map<string, string>();
  for (const p of profiles) {
    map.set(p.userId.toString(), p.employeeCode);
  }
  return map;
};

/**
 * GET /api/v1/attendance/me/today
 * Returns authenticated user's attendance state for the current company-local day.
 */
export const getMyTodayAttendance = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const actor = req.user!;
    assertSelfServiceOwnership(req, actor._id);
    const settings = await getOrCreateAttendanceSettings();
    const now = new Date();
    const localParts = getLocalDateParts(now, settings.timezone);
    const todayDate = localParts.dateStr;

    const [record, holiday, pendingCorrection] = await Promise.all([
      Attendance.findOne({ employeeId: actor._id, attendanceDate: todayDate }).populate(
        'employeeId',
        'fullName email avatarUrl globalRole isActive'
      ),
      CompanyHoliday.findOne({ date: todayDate }).lean(),
      AttendanceCorrectionRequest.findOne({
        employeeId: actor._id,
        attendanceDate: todayDate,
        status: 'PENDING',
      }).lean(),
    ]);

    const codeMap = await fetchEmployeeCodeMap([actor._id]);
    const isWeeklyOff = !settings.workingDays.includes(localParts.dayOfWeek);
    const officeClosed = localParts.minutesSinceMidnight >= parseHHmmToMinutes(settings.officeEndTime);

    res.status(200).json({
      success: true,
      data: {
        todayDate,
        timezone: settings.timezone,
        isWorkingDay: !isWeeklyOff && !holiday,
        isWeeklyOff,
        holiday: holiday ? toCompanyHolidayResponse(holiday) : null,
        officeClosed,
        hasPendingCorrectionToday: Boolean(pendingCorrection),
        settings: toAttendanceSettingsResponse(settings),
        record: record ? toAttendanceResponse(record, codeMap) : null,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/attendance/check-in
 * Marks authoritative server-side check-in for today's company-local date.
 */
export const checkIn = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    // Reject spoofed client timestamps or fields
    emptyAttendancePunchSchema.parse(req.body ?? {});
    const actor = req.user!;

    const settings = await getOrCreateAttendanceSettings();
    const now = new Date();
    const todayDate = getLocalDateString(now, settings.timezone);
    const snapshot = toScheduleSnapshot(settings);

    const createdRecord = await withManagerLock([`att:${actor._id}:${todayDate}`], async () => {
      let createdAttendanceId: Types.ObjectId | null = null;
      let createdAuditId: Types.ObjectId | null = null;

      try {
        return await withTransaction(async (session) => {
          createdAttendanceId = null;
          createdAuditId = null;
          const sessionOpts = session ? { session } : {};

          const existing = await Attendance.findOne({
            employeeId: actor._id,
            attendanceDate: todayDate,
          }).session(session ?? null);

          if (existing) {
            if (existing.checkInTime) {
              throw new AppError(
                `You have already checked in for ${todayDate}`,
                409,
                'ALREADY_CHECKED_IN'
              );
            }
            throw new AppError(
              `An attendance record (${existing.status}) already exists for ${todayDate}. Please submit a correction request if needed.`,
              409,
              'ATTENDANCE_ALREADY_RECORDED'
            );
          }

          const metrics = calculateAttendanceMetrics({
            attendanceDate: todayDate,
            checkInTime: now,
            checkOutTime: null,
            schedule: snapshot,
          });

          let saved: any;
          try {
            const [doc] = await Attendance.create(
              [
                {
                  employeeId: actor._id,
                  attendanceDate: todayDate,
                  checkInTime: now,
                  checkOutTime: null,
                  workingDurationMinutes: metrics.workingDurationMinutes,
                  status: metrics.status,
                  isLate: metrics.isLate,
                  isHalfDay: metrics.isHalfDay,
                  isIncomplete: metrics.isIncomplete,
                  source: 'SELF_SERVICE',
                  isManuallyCorrected: false,
                  scheduleSnapshot: snapshot,
                },
              ],
              sessionOpts
            );
            saved = doc;
            createdAttendanceId = doc._id;
          } catch (err: unknown) {
            const mongoErr = err as { code?: number };
            if (mongoErr?.code === 11000) {
              throw new AppError(
                `You have already checked in for ${todayDate}`,
                409,
                'ALREADY_CHECKED_IN'
              );
            }
            throw err;
          }

          const [auditDoc] = await HrAuditLog.create(
            [
              {
                actorId: actor._id,
                targetUserId: actor._id,
                action: 'ATTENDANCE_CHECK_IN',
                entityType: 'ATTENDANCE',
                entityId: saved._id,
                metadata: {
                  attendanceDate: todayDate,
                  checkInTime: now.toISOString(),
                  isLate: metrics.isLate,
                  status: metrics.status,
                },
              },
            ],
            sessionOpts
          );
          createdAuditId = auditDoc._id;

          return saved;
        });
      } catch (txError) {
        const supportsTx = await checkTransactionSupport();
        if (!supportsTx) {
          if (createdAuditId) {
            await HrAuditLog.deleteOne({ _id: createdAuditId }).catch(() => {});
          }
          if (createdAttendanceId) {
            await Attendance.deleteOne({ _id: createdAttendanceId }).catch(() => {});
          }
        }
        throw txError;
      }
    });

    await createdRecord.populate('employeeId', 'fullName email avatarUrl globalRole isActive');
    const codeMap = await fetchEmployeeCodeMap([actor._id]);

    res.status(201).json({
      success: true,
      data: {
        record: toAttendanceResponse(createdRecord, codeMap),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/attendance/check-out
 * Marks authoritative server-side check-out for today's company-local date and calculates hours/status.
 */
export const checkOut = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    // Reject spoofed client timestamps or fields
    emptyAttendancePunchSchema.parse(req.body ?? {});
    const actor = req.user!;

    const settings = await getOrCreateAttendanceSettings();
    const now = new Date();
    const todayDate = getLocalDateString(now, settings.timezone);

    const updatedRecord = await withManagerLock([`att:${actor._id}:${todayDate}`], async () => {
      let checkOutSnapshot: Record<string, unknown> | null = null;
      let targetAttendanceId: Types.ObjectId | null = null;
      let createdAuditId: Types.ObjectId | null = null;

      try {
        return await withTransaction(async (session) => {
          checkOutSnapshot = null;
          targetAttendanceId = null;
          createdAuditId = null;
          const sessionOpts = session ? { session } : {};

          const existing = await Attendance.findOne({
            employeeId: actor._id,
            attendanceDate: todayDate,
          }).session(session ?? null);

          if (!existing || !existing.checkInTime) {
            throw new AppError(
              'Check-out is only permitted after checking in for today',
              400,
              'CHECKIN_REQUIRED'
            );
          }

          if (existing.checkOutTime) {
            throw new AppError(
              `You have already checked out for ${todayDate}`,
              409,
              'ALREADY_CHECKED_OUT'
            );
          }

          if (now.getTime() < existing.checkInTime.getTime()) {
            throw new AppError(
              'Check-out time cannot be earlier than check-in time',
              400,
              'INVALID_TIME_RANGE'
            );
          }

          targetAttendanceId = existing._id;
          checkOutSnapshot = {
            checkOutTime: existing.checkOutTime,
            workingDurationMinutes: existing.workingDurationMinutes,
            status: existing.status,
            isLate: existing.isLate,
            isHalfDay: existing.isHalfDay,
            isIncomplete: existing.isIncomplete,
          };

          const metrics = calculateAttendanceMetrics({
            attendanceDate: existing.attendanceDate,
            checkInTime: existing.checkInTime,
            checkOutTime: now,
            schedule: existing.scheduleSnapshot,
          });

          const saved = await Attendance.findOneAndUpdate(
            { _id: existing._id, checkOutTime: null },
            {
              $set: {
                checkOutTime: now,
                workingDurationMinutes: metrics.workingDurationMinutes,
                status: metrics.status,
                isLate: metrics.isLate,
                isHalfDay: metrics.isHalfDay,
                isIncomplete: false,
              },
            },
            { returnDocument: 'after', ...sessionOpts }
          );

          if (!saved) {
            throw new AppError(
              `You have already checked out for ${todayDate}`,
              409,
              'ALREADY_CHECKED_OUT'
            );
          }

          const [auditDoc] = await HrAuditLog.create(
            [
              {
                actorId: actor._id,
                targetUserId: actor._id,
                action: 'ATTENDANCE_CHECK_OUT',
                entityType: 'ATTENDANCE',
                entityId: saved._id,
                metadata: {
                  attendanceDate: todayDate,
                  checkOutTime: now.toISOString(),
                  workingDurationMinutes: metrics.workingDurationMinutes,
                  status: metrics.status,
                  isLate: metrics.isLate,
                  isHalfDay: metrics.isHalfDay,
                },
              },
            ],
            sessionOpts
          );
          createdAuditId = auditDoc._id;

          return saved;
        });
      } catch (txError) {
        const supportsTx = await checkTransactionSupport();
        if (!supportsTx) {
          if (createdAuditId) {
            await HrAuditLog.deleteOne({ _id: createdAuditId }).catch(() => {});
          }
          if (targetAttendanceId && checkOutSnapshot) {
            await Attendance.updateOne(
              { _id: targetAttendanceId },
              { $set: checkOutSnapshot }
            ).catch(() => {});
          }
        }
        throw txError;
      }
    });

    await updatedRecord.populate('employeeId', 'fullName email avatarUrl globalRole isActive');
    const codeMap = await fetchEmployeeCodeMap([actor._id]);

    res.status(200).json({
      success: true,
      data: {
        record: toAttendanceResponse(updatedRecord, codeMap),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/attendance/me
 * Returns authenticated user's attendance history and period summary.
 */
export const getMyAttendanceHistory = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const actor = req.user!;
    assertSelfServiceOwnership(req, actor._id);
    const query = myAttendanceQuerySchema.parse(req.query);

    const result = await queryAttendanceWithSummary({
      allowedEmployeeIds: [actor._id],
      month: query.month,
      startDate: query.startDate,
      endDate: query.endDate,
      status: query.status,
      incompleteOnly: query.incompleteOnly,
      page: query.page,
      limit: query.limit,
      paginate: true,
    });

    res.status(200).json({
      success: true,
      data: {
        records: result.records,
        pagination: result.pagination,
        summary: result.summary,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/attendance/team
 * MANAGER & ADMIN endpoint returning attendance strictly for direct reports
 * (EmployeeProfile.reportingManagerId === req.user._id).
 * Project membership does NOT grant attendance access.
 */
export const getTeamAttendance = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const query = attendanceListQuerySchema.parse(req.query);
    const actor = req.user!;

    const directReportProfiles = await EmployeeProfile.find({ reportingManagerId: actor._id })
      .select('userId')
      .lean();
    const directReportIds = directReportProfiles.map((p) => p.userId);

    if (
      query.employeeId &&
      !directReportIds.some((id) => id.equals(query.employeeId!))
    ) {
      throw new AppError(
        'You can only view attendance for your direct reports',
        403,
        'FORBIDDEN'
      );
    }

    const result = await queryAttendanceWithSummary({
      allowedEmployeeIds: directReportIds,
      employeeId: query.employeeId,
      date: query.date,
      month: query.month,
      startDate: query.startDate,
      endDate: query.endDate,
      status: query.status,
      incompleteOnly: query.incompleteOnly,
      search: query.search,
      page: query.page,
      limit: query.limit,
      paginate: true,
    });

    res.status(200).json({
      success: true,
      data: {
        records: result.records,
        pagination: result.pagination,
        summary: result.summary,
        directReportsCount: directReportIds.length,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/attendance
 * Admin & HR_MANAGER organization-wide attendance listing with filters & pagination.
 */
export const listAttendanceRecords = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const query = attendanceListQuerySchema.parse(req.query);
    const result = await queryAttendanceWithSummary({
      employeeId: query.employeeId,
      date: query.date,
      month: query.month,
      startDate: query.startDate,
      endDate: query.endDate,
      status: query.status,
      incompleteOnly: query.incompleteOnly,
      search: query.search,
      page: query.page,
      limit: query.limit,
      paginate: true,
    });

    res.status(200).json({
      success: true,
      data: {
        records: result.records,
        pagination: result.pagination,
        summary: result.summary,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/attendance/:id
 * Admin & HR_MANAGER single attendance record retrieval.
 */
export const getAttendanceRecordById = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (!id || !isValidObjectId(id)) {
      throw new AppError('Invalid attendance identifier format', 400, 'INVALID_ID');
    }

    const record = await Attendance.findById(id).populate(
      'employeeId',
      'fullName email avatarUrl globalRole isActive'
    );
    if (!record) {
      throw new AppError('Attendance record not found', 404, 'ATTENDANCE_NOT_FOUND');
    }

    const empId =
      typeof record.employeeId === 'object' && (record.employeeId as any)._id
        ? (record.employeeId as any)._id
        : record.employeeId;
    const codeMap = await fetchEmployeeCodeMap([empId]);

    res.status(200).json({
      success: true,
      data: {
        record: toAttendanceResponse(record, codeMap),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/attendance
 * Admin & HR_MANAGER direct manual attendance creation for a missing record.
 */
export const createManualAttendanceRecord = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const validated = createManualAttendanceSchema.parse(req.body);
    const actor = req.user!;

    const settings = await getOrCreateAttendanceSettings();
    const todayDate = getLocalDateString(new Date(), settings.timezone);
    if (validated.attendanceDate > todayDate) {
      throw new AppError(
        `Cannot create attendance record for a future date (${validated.attendanceDate})`,
        400,
        'FUTURE_DATE_NOT_ALLOWED'
      );
    }

    const targetEmployee = await User.findById(validated.employeeId);
    if (!targetEmployee) {
      throw new AppError('Employee not found', 404, 'EMPLOYEE_NOT_FOUND');
    }

    if (actor.globalRole === 'HR_MANAGER' && targetEmployee.globalRole === 'ADMIN') {
      throw new AppError(
        'HR Managers cannot modify Administrator attendance records',
        403,
        'FORBIDDEN'
      );
    }

    const parsedCheckIn = validated.checkInTime
      ? parseTimeOnAttendanceDate(
          validated.checkInTime,
          validated.attendanceDate,
          settings.timezone,
          'checkInTime'
        )
      : null;
    const parsedCheckOut = validated.checkOutTime
      ? parseTimeOnAttendanceDate(
          validated.checkOutTime,
          validated.attendanceDate,
          settings.timezone,
          'checkOutTime'
        )
      : null;

    if (!parsedCheckIn && parsedCheckOut) {
      throw new AppError(
        'checkOutTime cannot be recorded without a checkInTime',
        400,
        'CHECKIN_REQUIRED'
      );
    }
    if (parsedCheckIn && parsedCheckOut && parsedCheckOut.getTime() < parsedCheckIn.getTime()) {
      throw new AppError(
        'checkOutTime cannot be earlier than checkInTime',
        400,
        'INVALID_TIME_RANGE'
      );
    }

    const snapshot = toScheduleSnapshot(settings);
    const metrics = calculateAttendanceMetrics({
      attendanceDate: validated.attendanceDate,
      checkInTime: parsedCheckIn,
      checkOutTime: parsedCheckOut,
      schedule: snapshot,
      overrideStatus: validated.status ?? null,
    });

    const createdRecord = await withManagerLock(
      [`att:${targetEmployee._id}:${validated.attendanceDate}`],
      async () => {
        let createdId: Types.ObjectId | null = null;
        let createdAuditId: Types.ObjectId | null = null;

        try {
          return await withTransaction(async (session) => {
            createdId = null;
            createdAuditId = null;
            const sessionOpts = session ? { session } : {};

            const existing = await Attendance.findOne({
              employeeId: targetEmployee._id,
              attendanceDate: validated.attendanceDate,
            }).session(session ?? null);

            if (existing) {
              throw new AppError(
                `An attendance record already exists for ${validated.attendanceDate}`,
                409,
                'DUPLICATE_ATTENDANCE'
              );
            }

            const [doc] = await Attendance.create(
              [
                {
                  employeeId: targetEmployee._id,
                  attendanceDate: validated.attendanceDate,
                  checkInTime: parsedCheckIn,
                  checkOutTime: parsedCheckOut,
                  workingDurationMinutes: metrics.workingDurationMinutes,
                  status: metrics.status,
                  isLate: metrics.isLate,
                  isHalfDay: metrics.isHalfDay,
                  isIncomplete: metrics.isIncomplete,
                  source: 'HR_MANUAL',
                  isManuallyCorrected: true,
                  manualRemarks: validated.manualRemarks ?? null,
                  correctedBy: actor._id,
                  correctedAt: new Date(),
                  scheduleSnapshot: snapshot,
                },
              ],
              sessionOpts
            );
            createdId = doc._id;

            const [auditDoc] = await HrAuditLog.create(
              [
                {
                  actorId: actor._id,
                  targetUserId: targetEmployee._id,
                  action: 'ATTENDANCE_MANUAL_CREATED',
                  entityType: 'ATTENDANCE',
                  entityId: doc._id,
                  metadata: {
                    attendanceDate: validated.attendanceDate,
                    status: metrics.status,
                    checkInTime: parsedCheckIn?.toISOString() ?? null,
                    checkOutTime: parsedCheckOut?.toISOString() ?? null,
                    workingDurationMinutes: metrics.workingDurationMinutes,
                    manualRemarks: validated.manualRemarks ?? null,
                  },
                },
              ],
              sessionOpts
            );
            createdAuditId = auditDoc._id;

            return doc;
          });
        } catch (txError) {
          const supportsTx = await checkTransactionSupport();
          if (!supportsTx) {
            if (createdAuditId) {
              await HrAuditLog.deleteOne({ _id: createdAuditId }).catch(() => {});
            }
            if (createdId) {
              await Attendance.deleteOne({ _id: createdId }).catch(() => {});
            }
          }
          throw txError;
        }
      }
    );

    await createdRecord.populate('employeeId', 'fullName email avatarUrl globalRole isActive');
    const codeMap = await fetchEmployeeCodeMap([targetEmployee._id]);

    res.status(201).json({
      success: true,
      data: {
        record: toAttendanceResponse(createdRecord, codeMap),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/v1/attendance/:id
 * Admin & HR_MANAGER manual edit of check-in/out timestamps, status, and remarks.
 */
export const updateManualAttendanceRecord = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (!id || !isValidObjectId(id)) {
      throw new AppError('Invalid attendance identifier format', 400, 'INVALID_ID');
    }

    const validated = updateManualAttendanceSchema.parse(req.body);
    const actor = req.user!;

    const peeked = await Attendance.findById(id).select('employeeId attendanceDate');
    if (!peeked) {
      throw new AppError('Attendance record not found', 404, 'ATTENDANCE_NOT_FOUND');
    }

    const updatedRecord = await withManagerLock(
      [`att:${peeked.employeeId}:${peeked.attendanceDate}`],
      async () => {
        let prevSnapshot: Record<string, unknown> | null = null;
        let recordUpdated = false;
        let createdAuditId: Types.ObjectId | null = null;

        try {
          return await withTransaction(async (session) => {
            prevSnapshot = null;
            recordUpdated = false;
            createdAuditId = null;
            const sessionOpts = session ? { session } : {};

            const existing = await Attendance.findById(id).session(session ?? null);
            if (!existing) {
              throw new AppError('Attendance record not found', 404, 'ATTENDANCE_NOT_FOUND');
            }

            const targetUser = await User.findById(existing.employeeId).session(session ?? null);
            if (
              actor.globalRole === 'HR_MANAGER' &&
              targetUser?.globalRole === 'ADMIN'
            ) {
              throw new AppError(
                'HR Managers cannot modify Administrator attendance records',
                403,
                'FORBIDDEN'
              );
            }

            const tz = existing.scheduleSnapshot?.timezone || 'Asia/Kolkata';

            const nextCheckIn =
              validated.checkInTime === undefined
                ? existing.checkInTime
                : validated.checkInTime === null
                ? null
                : parseTimeOnAttendanceDate(
                    validated.checkInTime,
                    existing.attendanceDate,
                    tz,
                    'checkInTime'
                  );

            const nextCheckOut =
              validated.checkOutTime === undefined
                ? existing.checkOutTime
                : validated.checkOutTime === null
                ? null
                : parseTimeOnAttendanceDate(
                    validated.checkOutTime,
                    existing.attendanceDate,
                    tz,
                    'checkOutTime'
                  );

            if (!nextCheckIn && nextCheckOut) {
              throw new AppError(
                'checkOutTime cannot exist without a checkInTime',
                400,
                'CHECKIN_REQUIRED'
              );
            }

            if (nextCheckIn && nextCheckOut && nextCheckOut.getTime() < nextCheckIn.getTime()) {
              throw new AppError(
                'checkOutTime cannot be earlier than checkInTime',
                400,
                'INVALID_TIME_RANGE'
              );
            }

            const metrics = calculateAttendanceMetrics({
              attendanceDate: existing.attendanceDate,
              checkInTime: nextCheckIn,
              checkOutTime: nextCheckOut,
              schedule: existing.scheduleSnapshot,
              overrideStatus: validated.status ?? null,
            });

            prevSnapshot = {
              checkInTime: existing.checkInTime,
              checkOutTime: existing.checkOutTime,
              workingDurationMinutes: existing.workingDurationMinutes,
              status: existing.status,
              isLate: existing.isLate,
              isHalfDay: existing.isHalfDay,
              isIncomplete: existing.isIncomplete,
              source: existing.source,
              isManuallyCorrected: existing.isManuallyCorrected,
              manualRemarks: existing.manualRemarks,
              correctedBy: existing.correctedBy,
              correctedAt: existing.correctedAt,
            };

            const nextRemarks =
              validated.manualRemarks !== undefined
                ? validated.manualRemarks
                : existing.manualRemarks;

            const saved = await Attendance.findOneAndUpdate(
              { _id: existing._id },
              {
                $set: {
                  checkInTime: nextCheckIn,
                  checkOutTime: nextCheckOut,
                  workingDurationMinutes: metrics.workingDurationMinutes,
                  status: metrics.status,
                  isLate: metrics.isLate,
                  isHalfDay: metrics.isHalfDay,
                  isIncomplete: metrics.isIncomplete,
                  source: 'HR_MANUAL',
                  isManuallyCorrected: true,
                  manualRemarks: nextRemarks,
                  correctedBy: actor._id,
                  correctedAt: new Date(),
                },
              },
              { returnDocument: 'after', ...sessionOpts }
            );
            recordUpdated = true;

            const [auditDoc] = await HrAuditLog.create(
              [
                {
                  actorId: actor._id,
                  targetUserId: existing.employeeId,
                  action: 'ATTENDANCE_MANUAL_UPDATED',
                  entityType: 'ATTENDANCE',
                  entityId: existing._id,
                  metadata: {
                    attendanceDate: existing.attendanceDate,
                    previous: {
                      checkInTime: existing.checkInTime?.toISOString() ?? null,
                      checkOutTime: existing.checkOutTime?.toISOString() ?? null,
                      workingDurationMinutes: existing.workingDurationMinutes,
                      status: existing.status,
                      isLate: existing.isLate,
                      isHalfDay: existing.isHalfDay,
                    },
                    next: {
                      checkInTime: nextCheckIn?.toISOString() ?? null,
                      checkOutTime: nextCheckOut?.toISOString() ?? null,
                      workingDurationMinutes: metrics.workingDurationMinutes,
                      status: metrics.status,
                      isLate: metrics.isLate,
                      isHalfDay: metrics.isHalfDay,
                      manualRemarks: nextRemarks,
                    },
                  },
                },
              ],
              sessionOpts
            );
            createdAuditId = auditDoc._id;

            return saved!;
          });
        } catch (txError) {
          const supportsTx = await checkTransactionSupport();
          if (!supportsTx) {
            if (createdAuditId) {
              await HrAuditLog.deleteOne({ _id: createdAuditId }).catch(() => {});
            }
            if (recordUpdated && prevSnapshot) {
              await Attendance.updateOne({ _id: peeked._id }, { $set: prevSnapshot }).catch(() => {});
            }
          }
          throw txError;
        }
      }
    );

    await updatedRecord.populate('employeeId', 'fullName email avatarUrl globalRole isActive');
    const codeMap = await fetchEmployeeCodeMap([peeked.employeeId]);

    res.status(200).json({
      success: true,
      data: {
        record: toAttendanceResponse(updatedRecord, codeMap),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/attendance/corrections
 * Employee submits an attendance correction request strictly for their own attendance.
 */
export const submitCorrectionRequest = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const validated = submitCorrectionSchema.parse(req.body);
    const actor = req.user!;

    const settings = await getOrCreateAttendanceSettings();
    const todayDate = getLocalDateString(new Date(), settings.timezone);

    if (validated.attendanceDate > todayDate) {
      throw new AppError(
        `Cannot submit an attendance correction request for a future date (${validated.attendanceDate})`,
        400,
        'FUTURE_DATE_NOT_ALLOWED'
      );
    }

    const reqDoc = await withManagerLock(
      [`att-corr:${actor._id}:${validated.attendanceDate}`],
      async () => {
        let createdReqId: Types.ObjectId | null = null;
        let createdAuditId: Types.ObjectId | null = null;

        try {
          return await withTransaction(async (session) => {
            createdReqId = null;
            createdAuditId = null;
            const sessionOpts = session ? { session } : {};

            const existingPending = await AttendanceCorrectionRequest.findOne({
              employeeId: actor._id,
              attendanceDate: validated.attendanceDate,
              status: 'PENDING',
            }).session(session ?? null);

            if (existingPending) {
              throw new AppError(
                `You already have a pending correction request for ${validated.attendanceDate}`,
                409,
                'PENDING_CORRECTION_EXISTS'
              );
            }

            const existingAttendance = await Attendance.findOne({
              employeeId: actor._id,
              attendanceDate: validated.attendanceDate,
            }).session(session ?? null);

            const tz = existingAttendance?.scheduleSnapshot?.timezone || settings.timezone;

            const requestedCheckIn = validated.requestedCheckInTime
              ? parseTimeOnAttendanceDate(
                  validated.requestedCheckInTime,
                  validated.attendanceDate,
                  tz,
                  'requestedCheckInTime'
                )
              : null;

            const requestedCheckOut = validated.requestedCheckOutTime
              ? parseTimeOnAttendanceDate(
                  validated.requestedCheckOutTime,
                  validated.attendanceDate,
                  tz,
                  'requestedCheckOutTime'
                )
              : null;

            // Validate requestType completeness
            if (validated.requestType === 'MISSED_CHECK_IN' && !requestedCheckIn) {
              throw new AppError(
                'requestedCheckInTime is required for a MISSED_CHECK_IN correction request',
                400,
                'VALIDATION_ERROR'
              );
            }
            if (validated.requestType === 'MISSED_CHECK_OUT' && !requestedCheckOut) {
              throw new AppError(
                'requestedCheckOutTime is required for a MISSED_CHECK_OUT correction request',
                400,
                'VALIDATION_ERROR'
              );
            }
            if (
              validated.requestType === 'WRONG_TIMESTAMPS' &&
              !requestedCheckIn &&
              !requestedCheckOut
            ) {
              throw new AppError(
                'Provide requestedCheckInTime and/or requestedCheckOutTime for WRONG_TIMESTAMPS',
                400,
                'VALIDATION_ERROR'
              );
            }
            if (validated.requestType === 'MISSING_RECORD' && !requestedCheckIn) {
              throw new AppError(
                'requestedCheckInTime is required for a MISSING_RECORD correction request',
                400,
                'VALIDATION_ERROR'
              );
            }

            // Validate logical time order against resulting check-in/check-out pair
            const effectiveCheckIn = requestedCheckIn ?? existingAttendance?.checkInTime ?? null;
            const effectiveCheckOut = requestedCheckOut ?? existingAttendance?.checkOutTime ?? null;

            if (effectiveCheckOut && !effectiveCheckIn) {
              throw new AppError(
                'A check-out time requires a check-in time either on record or in the request',
                400,
                'CHECKIN_REQUIRED'
              );
            }

            if (
              effectiveCheckIn &&
              effectiveCheckOut &&
              effectiveCheckOut.getTime() < effectiveCheckIn.getTime()
            ) {
              throw new AppError(
                'Requested check-out time cannot be earlier than check-in time',
                400,
                'INVALID_TIME_RANGE'
              );
            }

            let saved: any;
            try {
              const [created] = await AttendanceCorrectionRequest.create(
                [
                  {
                    employeeId: actor._id,
                    attendanceId: existingAttendance?._id ?? null,
                    attendanceDate: validated.attendanceDate,
                    requestType: validated.requestType,
                    requestedCheckInTime: requestedCheckIn,
                    requestedCheckOutTime: requestedCheckOut,
                    reason: validated.reason,
                    status: 'PENDING',
                  },
                ],
                sessionOpts
              );
              saved = created;
              createdReqId = created._id;
            } catch (err: unknown) {
              const mongoErr = err as { code?: number };
              if (mongoErr?.code === 11000) {
                throw new AppError(
                  `You already have a pending correction request for ${validated.attendanceDate}`,
                  409,
                  'PENDING_CORRECTION_EXISTS'
                );
              }
              throw err;
            }

            const [auditDoc] = await HrAuditLog.create(
              [
                {
                  actorId: actor._id,
                  targetUserId: actor._id,
                  action: 'ATTENDANCE_CORRECTION_SUBMITTED',
                  entityType: 'ATTENDANCE_CORRECTION',
                  entityId: saved._id,
                  metadata: {
                    attendanceDate: validated.attendanceDate,
                    requestType: validated.requestType,
                    requestedCheckInTime: requestedCheckIn?.toISOString() ?? null,
                    requestedCheckOutTime: requestedCheckOut?.toISOString() ?? null,
                  },
                },
              ],
              sessionOpts
            );
            createdAuditId = auditDoc._id;

            return saved;
          });
        } catch (txError) {
          const supportsTx = await checkTransactionSupport();
          if (!supportsTx) {
            if (createdAuditId) {
              await HrAuditLog.deleteOne({ _id: createdAuditId }).catch(() => {});
            }
            if (createdReqId) {
              await AttendanceCorrectionRequest.deleteOne({ _id: createdReqId }).catch(() => {});
            }
          }
          throw txError;
        }
      }
    );

    await reqDoc.populate('employeeId', 'fullName email globalRole isActive');
    const codeMap = await fetchEmployeeCodeMap([actor._id]);

    res.status(201).json({
      success: true,
      data: {
        correctionRequest: toCorrectionRequestResponse(reqDoc, codeMap),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/attendance/corrections/me
 * Lists authenticated user's own correction request history.
 */
export const getMyCorrectionRequests = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const actor = req.user!;
    assertSelfServiceOwnership(req, actor._id);
    const query = myCorrectionsQuerySchema.parse(req.query);

    const filter: Record<string, unknown> = { employeeId: actor._id };
    if (query.status) {
      filter.status = query.status;
    }

    const total = await AttendanceCorrectionRequest.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(total / query.limit));
    const skip = (query.page - 1) * query.limit;

    const docs = await AttendanceCorrectionRequest.find(filter)
      .populate('employeeId', 'fullName email globalRole isActive')
      .populate('reviewedBy', 'fullName email globalRole isActive')
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit);

    const codeMap = await fetchEmployeeCodeMap([actor._id]);

    res.status(200).json({
      success: true,
      data: {
        correctionRequests: docs.map((d) => toCorrectionRequestResponse(d, codeMap)),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages,
        },
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/attendance/corrections
 * Admin & HR_MANAGER listing of organization correction requests.
 */
export const listAllCorrectionRequests = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const query = adminCorrectionsQuerySchema.parse(req.query);
    const filter: Record<string, unknown> = {};
    if (query.status) filter.status = query.status;
    if (query.employeeId) filter.employeeId = query.employeeId;
    if (query.startDate || query.endDate) {
      const range: Record<string, string> = {};
      if (query.startDate) range.$gte = query.startDate;
      if (query.endDate) range.$lte = query.endDate;
      filter.attendanceDate = range;
    }

    const total = await AttendanceCorrectionRequest.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(total / query.limit));
    const skip = (query.page - 1) * query.limit;

    const docs = await AttendanceCorrectionRequest.find(filter)
      .populate('employeeId', 'fullName email globalRole isActive')
      .populate('reviewedBy', 'fullName email globalRole isActive')
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit);

    const empIds = Array.from(
      new Set(
        docs.map((d: any) =>
          d.employeeId && d.employeeId._id
            ? d.employeeId._id.toString()
            : d.employeeId.toString()
        )
      )
    ).map((id) => new Types.ObjectId(id));
    const codeMap = await fetchEmployeeCodeMap(empIds);

    res.status(200).json({
      success: true,
      data: {
        correctionRequests: docs.map((d) => toCorrectionRequestResponse(d, codeMap)),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages,
        },
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/v1/attendance/corrections/:id/review
 * Admin or HR_MANAGER approves or rejects a PENDING correction request.
 * On approval, atomically updates/creates Attendance and recalculates hours/status.
 */
export const reviewCorrectionRequest = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (!id || !isValidObjectId(id)) {
      throw new AppError('Invalid correction request identifier format', 400, 'INVALID_ID');
    }

    const validated = reviewCorrectionSchema.parse(req.body);
    const actor = req.user!;

    const peeked = await AttendanceCorrectionRequest.findById(id).select(
      'employeeId attendanceDate'
    );
    if (!peeked) {
      throw new AppError('Correction request not found', 404, 'CORRECTION_NOT_FOUND');
    }

    const settings = await getOrCreateAttendanceSettings();

    const result = await withManagerLock(
      [
        `att-corr:${peeked.employeeId}:${peeked.attendanceDate}`,
        `att:${peeked.employeeId}:${peeked.attendanceDate}`,
      ],
      async () => {
        let reqSaved = false;
        let createdAttendanceId: Types.ObjectId | null = null;
        let updatedAttendancePrev: Record<string, unknown> | null = null;
        let updatedAttendanceId: Types.ObjectId | null = null;
        let createdAuditId: Types.ObjectId | null = null;

        try {
          return await withTransaction(async (session) => {
            reqSaved = false;
            createdAttendanceId = null;
            updatedAttendancePrev = null;
            updatedAttendanceId = null;
            createdAuditId = null;
            const sessionOpts = session ? { session } : {};

            const correction = await AttendanceCorrectionRequest.findById(id).session(
              session ?? null
            );
            if (!correction) {
              throw new AppError('Correction request not found', 404, 'CORRECTION_NOT_FOUND');
            }

            if (correction.status !== 'PENDING') {
              throw new AppError(
                `Correction request has already been ${correction.status.toLowerCase()}`,
                409,
                'ALREADY_REVIEWED'
              );
            }

            if (correction.employeeId.equals(actor._id)) {
              throw new AppError(
                'You cannot review or approve your own attendance correction request',
                403,
                'SELF_APPROVAL_FORBIDDEN'
              );
            }

            const targetEmployee = await User.findById(correction.employeeId).session(
              session ?? null
            );
            if (
              actor.globalRole === 'HR_MANAGER' &&
              targetEmployee?.globalRole === 'ADMIN'
            ) {
              throw new AppError(
                'HR Managers cannot approve or reject Administrator correction requests',
                403,
                'FORBIDDEN'
              );
            }

            const reviewTime = new Date();
            let savedAttendance: any = null;

            if (validated.decision === 'APPROVED') {
              const existingAttendance = await Attendance.findOne({
                employeeId: correction.employeeId,
                attendanceDate: correction.attendanceDate,
              }).session(session ?? null);

              const schedule = existingAttendance?.scheduleSnapshot
                ? existingAttendance.scheduleSnapshot
                : toScheduleSnapshot(settings);

              const nextCheckIn =
                correction.requestedCheckInTime ?? existingAttendance?.checkInTime ?? null;
              const nextCheckOut =
                correction.requestedCheckOutTime ?? existingAttendance?.checkOutTime ?? null;

              if (nextCheckOut && !nextCheckIn) {
                throw new AppError(
                  'Cannot approve check-out correction without a valid check-in time',
                  400,
                  'CHECKIN_REQUIRED'
                );
              }

              if (nextCheckIn && nextCheckOut && nextCheckOut.getTime() < nextCheckIn.getTime()) {
                throw new AppError(
                  'Resulting check-out time cannot be earlier than check-in time',
                  400,
                  'INVALID_TIME_RANGE'
                );
              }

              const metrics = calculateAttendanceMetrics({
                attendanceDate: correction.attendanceDate,
                checkInTime: nextCheckIn,
                checkOutTime: nextCheckOut,
                schedule,
              });

              if (existingAttendance) {
                updatedAttendanceId = existingAttendance._id;
                updatedAttendancePrev = {
                  checkInTime: existingAttendance.checkInTime,
                  checkOutTime: existingAttendance.checkOutTime,
                  workingDurationMinutes: existingAttendance.workingDurationMinutes,
                  status: existingAttendance.status,
                  isLate: existingAttendance.isLate,
                  isHalfDay: existingAttendance.isHalfDay,
                  isIncomplete: existingAttendance.isIncomplete,
                  source: existingAttendance.source,
                  isManuallyCorrected: existingAttendance.isManuallyCorrected,
                  manualRemarks: existingAttendance.manualRemarks,
                  correctedBy: existingAttendance.correctedBy,
                  correctedAt: existingAttendance.correctedAt,
                };

                savedAttendance = await Attendance.findOneAndUpdate(
                  { _id: existingAttendance._id },
                  {
                    $set: {
                      checkInTime: nextCheckIn,
                      checkOutTime: nextCheckOut,
                      workingDurationMinutes: metrics.workingDurationMinutes,
                      status: metrics.status,
                      isLate: metrics.isLate,
                      isHalfDay: metrics.isHalfDay,
                      isIncomplete: metrics.isIncomplete,
                      source: 'CORRECTION_REQUEST',
                      isManuallyCorrected: true,
                      manualRemarks: validated.reviewRemarks ?? correction.reason,
                      correctedBy: actor._id,
                      correctedAt: reviewTime,
                    },
                  },
                  { returnDocument: 'after', ...sessionOpts }
                );
              } else {
                const [created] = await Attendance.create(
                  [
                    {
                      employeeId: correction.employeeId,
                      attendanceDate: correction.attendanceDate,
                      checkInTime: nextCheckIn,
                      checkOutTime: nextCheckOut,
                      workingDurationMinutes: metrics.workingDurationMinutes,
                      status: metrics.status,
                      isLate: metrics.isLate,
                      isHalfDay: metrics.isHalfDay,
                      isIncomplete: metrics.isIncomplete,
                      source: 'CORRECTION_REQUEST',
                      isManuallyCorrected: true,
                      manualRemarks: validated.reviewRemarks ?? correction.reason,
                      correctedBy: actor._id,
                      correctedAt: reviewTime,
                      scheduleSnapshot: schedule,
                    },
                  ],
                  sessionOpts
                );
                savedAttendance = created;
                createdAttendanceId = created._id;
              }
            }

            const reviewed = await AttendanceCorrectionRequest.findOneAndUpdate(
              { _id: correction._id, status: 'PENDING' },
              {
                $set: {
                  status: validated.decision,
                  reviewedBy: actor._id,
                  reviewedAt: reviewTime,
                  reviewRemarks: validated.reviewRemarks ?? null,
                  ...(savedAttendance ? { attendanceId: savedAttendance._id } : {}),
                },
              },
              { returnDocument: 'after', ...sessionOpts }
            );

            if (!reviewed) {
              throw new AppError(
                'Correction request was concurrently reviewed. Please refresh.',
                409,
                'ALREADY_REVIEWED'
              );
            }
            reqSaved = true;

            const [auditDoc] = await HrAuditLog.create(
              [
                {
                  actorId: actor._id,
                  targetUserId: correction.employeeId,
                  action:
                    validated.decision === 'APPROVED'
                      ? 'ATTENDANCE_CORRECTION_APPROVED'
                      : 'ATTENDANCE_CORRECTION_REJECTED',
                  entityType: 'ATTENDANCE_CORRECTION',
                  entityId: correction._id,
                  metadata: {
                    attendanceDate: correction.attendanceDate,
                    decision: validated.decision,
                    reviewRemarks: validated.reviewRemarks ?? null,
                    ...(savedAttendance
                      ? {
                          attendanceId: savedAttendance._id.toString(),
                          newStatus: savedAttendance.status,
                          workingDurationMinutes: savedAttendance.workingDurationMinutes,
                        }
                      : {}),
                  },
                },
              ],
              sessionOpts
            );
            createdAuditId = auditDoc._id;

            return { correctionRequest: reviewed, attendanceRecord: savedAttendance };
          });
        } catch (txError) {
          const supportsTx = await checkTransactionSupport();
          if (!supportsTx) {
            if (createdAuditId) {
              await HrAuditLog.deleteOne({ _id: createdAuditId }).catch(() => {});
            }
            if (reqSaved) {
              await AttendanceCorrectionRequest.updateOne(
                { _id: id },
                {
                  $set: {
                    status: 'PENDING',
                    reviewedBy: null,
                    reviewedAt: null,
                    reviewRemarks: null,
                  },
                }
              ).catch(() => {});
            }
            if (createdAttendanceId) {
              await Attendance.deleteOne({ _id: createdAttendanceId }).catch(() => {});
            } else if (updatedAttendanceId && updatedAttendancePrev) {
              await Attendance.updateOne(
                { _id: updatedAttendanceId },
                { $set: updatedAttendancePrev }
              ).catch(() => {});
            }
          }
          throw txError;
        }
      }
    );

    await result.correctionRequest.populate([
      { path: 'employeeId', select: 'fullName email globalRole isActive' },
      { path: 'reviewedBy', select: 'fullName email globalRole isActive' },
    ]);
    if (result.attendanceRecord) {
      await result.attendanceRecord.populate(
        'employeeId',
        'fullName email avatarUrl globalRole isActive'
      );
    }

    const codeMap = await fetchEmployeeCodeMap([peeked.employeeId]);

    res.status(200).json({
      success: true,
      data: {
        correctionRequest: toCorrectionRequestResponse(result.correctionRequest, codeMap),
        attendanceRecord: result.attendanceRecord
          ? toAttendanceResponse(result.attendanceRecord, codeMap)
          : null,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/attendance/settings
 */
export const getAttendanceSettings = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const settings = await getOrCreateAttendanceSettings();
    res.status(200).json({
      success: true,
      data: {
        settings: toAttendanceSettingsResponse(settings),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PUT / PATCH /api/v1/attendance/settings
 * Admin & HR_MANAGER updates office timing, working days, and timezone.
 * Grace period remains fixed at 15 minutes; historical Attendance snapshots are preserved.
 */
export const updateAttendanceSettings = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const validated = updateAttendanceSettingsSchema.parse(req.body);
    const actor = req.user!;

    const uniqueWorkingDays = Array.from(new Set(validated.workingDays)).sort((a, b) => a - b);
    const scheduledDurationMinutes =
      parseHHmmToMinutes(validated.officeEndTime) -
      parseHHmmToMinutes(validated.officeStartTime);

    const existing = await getOrCreateAttendanceSettings();
    const prevValues = {
      officeStartTime: existing.officeStartTime,
      officeEndTime: existing.officeEndTime,
      workingDays: existing.workingDays,
      timezone: existing.timezone,
      scheduledDurationMinutes: existing.scheduledDurationMinutes,
    };

    const updated = await AttendanceSettings.findOneAndUpdate(
      { key: 'DEFAULT' },
      {
        $set: {
          officeStartTime: validated.officeStartTime,
          officeEndTime: validated.officeEndTime,
          workingDays: uniqueWorkingDays,
          scheduledDurationMinutes,
          ...(validated.timezone ? { timezone: validated.timezone } : {}),
          updatedBy: actor._id,
        },
      },
      { returnDocument: 'after', upsert: true }
    );

    await HrAuditLog.create({
      actorId: actor._id,
      targetUserId: actor._id,
      action: 'ATTENDANCE_SETTINGS_UPDATED',
      entityType: 'ATTENDANCE_SETTINGS',
      entityId: updated!._id,
      metadata: {
        previous: prevValues,
        next: {
          officeStartTime: updated!.officeStartTime,
          officeEndTime: updated!.officeEndTime,
          workingDays: updated!.workingDays,
          timezone: updated!.timezone,
          scheduledDurationMinutes: updated!.scheduledDurationMinutes,
        },
      },
    });

    res.status(200).json({
      success: true,
      data: {
        settings: toAttendanceSettingsResponse(updated!),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/attendance/holidays
 */
export const listCompanyHolidays = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const holidays = await CompanyHoliday.find().sort({ date: 1 });
    res.status(200).json({
      success: true,
      data: {
        holidays: holidays.map(toCompanyHolidayResponse),
        total: holidays.length,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/attendance/holidays
 * Admin & HR_MANAGER adds a company holiday.
 */
export const createCompanyHoliday = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const validated = createHolidaySchema.parse(req.body);
    const actor = req.user!;

    const existing = await CompanyHoliday.findOne({ date: validated.date });
    if (existing) {
      throw new AppError(
        `A company holiday already exists on ${validated.date}`,
        409,
        'DUPLICATE_HOLIDAY'
      );
    }

    const holiday = await CompanyHoliday.create({
      date: validated.date,
      name: validated.name,
      description: validated.description,
      createdBy: actor._id,
      updatedBy: actor._id,
    });

    await HrAuditLog.create({
      actorId: actor._id,
      targetUserId: actor._id,
      action: 'COMPANY_HOLIDAY_CREATED',
      entityType: 'COMPANY_HOLIDAY',
      entityId: holiday._id,
      metadata: {
        date: holiday.date,
        name: holiday.name,
      },
    });

    res.status(201).json({
      success: true,
      data: {
        holiday: toCompanyHolidayResponse(holiday),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/v1/attendance/holidays/:id
 * Admin & HR_MANAGER updates a company holiday.
 */
export const updateCompanyHoliday = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (!id || !isValidObjectId(id)) {
      throw new AppError('Invalid holiday identifier format', 400, 'INVALID_ID');
    }

    const validated = updateHolidaySchema.parse(req.body);
    const actor = req.user!;

    const existing = await CompanyHoliday.findById(id);
    if (!existing) {
      throw new AppError('Company holiday not found', 404, 'HOLIDAY_NOT_FOUND');
    }

    if (validated.date && validated.date !== existing.date) {
      const collision = await CompanyHoliday.findOne({
        date: validated.date,
        _id: { $ne: existing._id },
      });
      if (collision) {
        throw new AppError(
          `A company holiday already exists on ${validated.date}`,
          409,
          'DUPLICATE_HOLIDAY'
        );
      }
    }

    const prevSnapshot = {
      date: existing.date,
      name: existing.name,
      description: existing.description,
    };

    if (validated.date !== undefined) existing.date = validated.date;
    if (validated.name !== undefined) existing.name = validated.name;
    if (validated.description !== undefined) existing.description = validated.description;
    existing.updatedBy = actor._id;
    await existing.save();

    await HrAuditLog.create({
      actorId: actor._id,
      targetUserId: actor._id,
      action: 'COMPANY_HOLIDAY_UPDATED',
      entityType: 'COMPANY_HOLIDAY',
      entityId: existing._id,
      metadata: {
        previous: prevSnapshot,
        next: {
          date: existing.date,
          name: existing.name,
          description: existing.description,
        },
      },
    });

    res.status(200).json({
      success: true,
      data: {
        holiday: toCompanyHolidayResponse(existing),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/v1/attendance/holidays/:id
 * Admin & HR_MANAGER deletes a company holiday.
 */
export const deleteCompanyHoliday = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (!id || !isValidObjectId(id)) {
      throw new AppError('Invalid holiday identifier format', 400, 'INVALID_ID');
    }

    const deleted = await CompanyHoliday.findByIdAndDelete(id);
    if (!deleted) {
      throw new AppError('Company holiday not found', 404, 'HOLIDAY_NOT_FOUND');
    }

    const actor = req.user!;
    await HrAuditLog.create({
      actorId: actor._id,
      targetUserId: actor._id,
      action: 'COMPANY_HOLIDAY_DELETED',
      entityType: 'COMPANY_HOLIDAY',
      entityId: deleted._id,
      metadata: {
        date: deleted.date,
        name: deleted.name,
      },
    });

    res.status(200).json({
      success: true,
      data: {
        deletedId: deleted._id.toString(),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/attendance/reconcile-absent
 * Admin & HR_MANAGER endpoint to safely trigger/reconcile automatic absent marking.
 */
export const reconcileAbsentAttendance = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const validated = reconcileAbsentSchema.parse(req.body ?? {});
    const actor = req.user!;

    const result = await runAutoAbsentMarking({
      targetDate: validated.date,
      actorId: actor._id,
      enforceClosingTimeForToday: true,
      throwIfBeforeClosing: true,
    });

    res.status(200).json({
      success: true,
      data: {
        reconciliation: result,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/attendance/reports
 * Admin & HR_MANAGER daily, monthly, and employee-wise attendance report with counts & totals.
 */
export const getAttendanceReport = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const query = attendanceReportQuerySchema.parse(req.query);
    const settings = await getOrCreateAttendanceSettings();

    let effectiveDate = query.date;
    let effectiveMonth = query.month;
    if (
      query.reportType === 'DAILY' &&
      !effectiveDate &&
      !effectiveMonth &&
      !query.startDate &&
      !query.endDate
    ) {
      effectiveDate = getLocalDateString(new Date(), settings.timezone);
    } else if (
      query.reportType === 'MONTHLY' &&
      !effectiveDate &&
      !effectiveMonth &&
      !query.startDate &&
      !query.endDate
    ) {
      effectiveMonth = getLocalDateString(new Date(), settings.timezone).slice(0, 7);
    }

    const result = await queryAttendanceWithSummary({
      employeeId: query.employeeId,
      date: effectiveDate,
      month: effectiveMonth,
      startDate: query.startDate,
      endDate: query.endDate,
      status: query.status,
      incompleteOnly: query.incompleteOnly,
      search: query.search,
      page: query.page,
      limit: query.limit,
      paginate: true,
    });

    // Aggregate per-employee breakdown across all filtered records
    const breakdownMap = new Map<
      string,
      {
        employeeId: string;
        fullName: string;
        email: string;
        employeeCode: string | null;
        isActive: boolean;
        records: typeof result.allFilteredRaw;
      }
    >();

    for (const rec of result.allFilteredRaw as any[]) {
      const empObj =
        rec.employeeId && typeof rec.employeeId === 'object' ? rec.employeeId : null;
      const empIdStr = empObj?._id ? empObj._id.toString() : rec.employeeId.toString();
      let bucket = breakdownMap.get(empIdStr);
      if (!bucket) {
        bucket = {
          employeeId: empIdStr,
          fullName: empObj?.fullName ?? 'Unknown',
          email: empObj?.email ?? '',
          employeeCode: result.employeeCodeByUserId.get(empIdStr) ?? null,
          isActive: empObj ? Boolean(empObj.isActive) : true,
          records: [],
        };
        breakdownMap.set(empIdStr, bucket);
      }
      bucket.records.push(rec);
    }

    const employeeBreakdown = Array.from(breakdownMap.values())
      .map((b) => {
        const s = computeAttendanceSummary(b.records);
        return {
          employeeId: b.employeeId,
          fullName: b.fullName,
          email: b.email,
          employeeCode: b.employeeCode,
          isActive: b.isActive,
          ...s,
        };
      })
      .sort((a, b) => a.fullName.localeCompare(b.fullName));

    res.status(200).json({
      success: true,
      data: {
        reportType: query.reportType,
        timezone: settings.timezone,
        records: result.records,
        pagination: result.pagination,
        summary: result.summary,
        employeeBreakdown,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/attendance/reports/export
 * Admin & HR_MANAGER CSV and Excel (.xlsx) export using the exact same filter logic as reports
 * and company-timezone timestamp formatting.
 */
export const exportAttendanceReport = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const query = attendanceExportQuerySchema.parse(req.query);
    const settings = await getOrCreateAttendanceSettings();

    // Never permit an unbounded full-table export when no date/month/date-range filter is supplied
    const hasExplicitDateFilter = Boolean(
      query.date || query.month || query.startDate || query.endDate
    );
    const effectiveMonth =
      query.month ?? (!hasExplicitDateFilter ? getDefaultExportMonth() : undefined);

    const result = await queryAttendanceWithSummary({
      employeeId: query.employeeId,
      date: query.date,
      month: effectiveMonth,
      startDate: query.startDate,
      endDate: query.endDate,
      status: query.status,
      incompleteOnly: query.incompleteOnly,
      search: query.search,
      paginate: false,
    });

    const headers = [
      'Attendance Date',
      'Timezone',
      'Employee Code',
      'Employee Name',
      'Email',
      'Account Status',
      'Check-In Time',
      'Check-Out Time',
      'Working Minutes',
      'Working Hours',
      'Status',
      'Late Flag',
      'Half-Day Flag',
      'Incomplete Flag',
      'Source',
      'Remarks',
    ];

    const rows: Array<Array<string | number | null>> = (result.allFilteredRaw as any[]).map(
      (rec) => {
        const empObj =
          rec.employeeId && typeof rec.employeeId === 'object' ? rec.employeeId : null;
        const empIdStr = empObj?._id ? empObj._id.toString() : rec.employeeId.toString();
        const tz = rec.scheduleSnapshot?.timezone || settings.timezone;
        const empCode = result.employeeCodeByUserId.get(empIdStr) ?? '';
        const duration = Number(rec.workingDurationMinutes ?? 0);

        return [
          rec.attendanceDate,
          tz,
          empCode,
          empObj?.fullName ?? '',
          empObj?.email ?? '',
          empObj?.isActive ? 'ACTIVE' : 'INACTIVE',
          formatTimestampInTimezone(rec.checkInTime, tz),
          formatTimestampInTimezone(rec.checkOutTime, tz),
          duration,
          formatDurationMinutes(duration),
          rec.status,
          rec.isLate ? 'YES' : 'NO',
          rec.isHalfDay ? 'YES' : 'NO',
          rec.isIncomplete ? 'YES' : 'NO',
          rec.source ?? 'SELF_SERVICE',
          rec.manualRemarks ?? '',
        ];
      }
    );

    const dateSuffix =
      query.date ||
      query.month ||
      (query.startDate && query.endDate
        ? `${query.startDate}_to_${query.endDate}`
        : getLocalDateString(new Date(), settings.timezone));

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (query.format === 'xlsx') {
      const buffer = buildXlsxBuffer('Attendance Report', headers, rows);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="attendance-report-${dateSuffix}.xlsx"`
      );
      res.status(200).send(buffer);
      return;
    }

    const csvBuffer = buildCsvBuffer(headers, rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="attendance-report-${dateSuffix}.csv"`
    );
    res.status(200).send(csvBuffer);
  } catch (error) {
    next(error);
  }
};
