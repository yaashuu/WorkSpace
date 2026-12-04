import { Router } from 'express';
import {
  createEmployee,
  listEmployees,
  getMyEmployeeProfile,
  updateMyEmployeeProfile,
  getMyTeam,
  getEmployeeById,
  updateEmployee,
  assignReportingManager,
  listHrAuditLogs,
} from '../controllers/employeeController';
import {
  authenticate,
  requireAdminOrHrManager,
  requireRoles,
} from '../middleware/auth';

const router = Router();

// All employee endpoints require active authentication and completed first-login password change
router.use(authenticate);

// Self-service & scoped routes (must be registered before /:id)
router.get('/me', getMyEmployeeProfile);
router.patch('/me', updateMyEmployeeProfile);
router.get('/my-team', requireRoles('MANAGER', 'ADMIN'), getMyTeam);
router.get('/audit-logs', requireAdminOrHrManager, listHrAuditLogs);

// Directory (Admin, HR_MANAGER, and relationship-scoped MANAGER) & provisioning (Admin & HR_MANAGER only)
router.get('/', requireRoles('ADMIN', 'HR_MANAGER', 'MANAGER'), listEmployees);
router.post('/', requireAdminOrHrManager, createEmployee);

// Individual employee profile & reporting manager endpoints
router.get('/:id', getEmployeeById);
router.patch('/:id', requireAdminOrHrManager, updateEmployee);
router.patch('/:id/reporting-manager', requireAdminOrHrManager, assignReportingManager);

export { router as employeeRouter };
export default router;
