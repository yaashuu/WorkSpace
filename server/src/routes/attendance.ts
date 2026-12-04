import { Router } from 'express';
import {
  getMyTodayAttendance,
  checkIn,
  checkOut,
  getMyAttendanceHistory,
  getTeamAttendance,
  listAttendanceRecords,
  getAttendanceRecordById,
  createManualAttendanceRecord,
  updateManualAttendanceRecord,
  submitCorrectionRequest,
  getMyCorrectionRequests,
  listAllCorrectionRequests,
  reviewCorrectionRequest,
  getAttendanceSettings,
  updateAttendanceSettings,
  listCompanyHolidays,
  createCompanyHoliday,
  updateCompanyHoliday,
  deleteCompanyHoliday,
  reconcileAbsentAttendance,
  getAttendanceReport,
  exportAttendanceReport,
} from '../controllers/attendanceController';
import {
  authenticate,
  requireAdminOrHrManager,
  requireRoles,
} from '../middleware/auth';

const router = Router();

// All attendance endpoints require active authentication and completed first-login password change
router.use(authenticate);

// Self-service attendance & correction request routes (must be before /:id)
router.get('/me/today', getMyTodayAttendance);
router.get('/me', getMyAttendanceHistory);
router.post('/check-in', checkIn);
router.post('/check-out', checkOut);

// Manager direct-report attendance route
router.get('/team', requireRoles('MANAGER', 'ADMIN'), getTeamAttendance);

// Settings & Company Holidays (read allowed for authenticated employees; writes strictly Admin & HR)
router.get('/settings', getAttendanceSettings);
router.put('/settings', requireAdminOrHrManager, updateAttendanceSettings);
router.patch('/settings', requireAdminOrHrManager, updateAttendanceSettings);

router.get('/holidays', listCompanyHolidays);
router.post('/holidays', requireAdminOrHrManager, createCompanyHoliday);
router.patch('/holidays/:id', requireAdminOrHrManager, updateCompanyHoliday);
router.delete('/holidays/:id', requireAdminOrHrManager, deleteCompanyHoliday);

// Safe manual absent reconciliation (Admin & HR)
router.post('/reconcile-absent', requireAdminOrHrManager, reconcileAbsentAttendance);

// Correction requests workflow
router.get('/corrections/me', getMyCorrectionRequests);
router.get('/corrections', requireAdminOrHrManager, listAllCorrectionRequests);
router.post('/corrections', submitCorrectionRequest);
router.patch('/corrections/:id/review', requireAdminOrHrManager, reviewCorrectionRequest);

// Reports & Exports (Admin & HR only)
router.get('/reports/export', requireAdminOrHrManager, exportAttendanceReport);
router.get('/reports', requireAdminOrHrManager, getAttendanceReport);

// Organization attendance CRUD (Admin & HR only)
router.get('/', requireAdminOrHrManager, listAttendanceRecords);
router.post('/', requireAdminOrHrManager, createManualAttendanceRecord);
router.get('/:id', requireAdminOrHrManager, getAttendanceRecordById);
router.patch('/:id', requireAdminOrHrManager, updateManualAttendanceRecord);

export { router as attendanceRouter };
export default router;
