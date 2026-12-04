import { Router } from 'express';
import {
  applyLeave,
  approveLeaveRequest,
  cancelLeaveRequest,
  getLeaveRequestById,
  getMyLeaveRequests,
  getPendingLeaveRequests,
  listLeaveRequests,
  overrideLeaveDecision,
  rejectLeaveRequest,
  withdrawLeaveRequest,
} from '../controllers/leaveController';
import {
  authenticate,
  requireAdminOrHrManager,
  requireRoles,
} from '../middleware/auth';

const router = Router();

// All leave endpoints require active authentication and completed first-login password change
router.use(authenticate);

// Self-service endpoints (must precede /:id)
router.get('/me', getMyLeaveRequests);
router.post('/', applyLeave);

// Approver queues & organization/team views (must precede /:id)
router.get('/pending', requireRoles('ADMIN', 'HR_MANAGER', 'MANAGER'), getPendingLeaveRequests);
router.get('/', requireRoles('ADMIN', 'HR_MANAGER', 'MANAGER'), listLeaveRequests);

// Single leave record lookup (scoped inside controller + anti-oracle 403)
router.get('/:id', getLeaveRequestById);

// State transitions
router.post('/:id/approve', requireRoles('ADMIN', 'HR_MANAGER', 'MANAGER'), approveLeaveRequest);
router.post('/:id/reject', requireRoles('ADMIN', 'HR_MANAGER', 'MANAGER'), rejectLeaveRequest);
router.post('/:id/override', requireAdminOrHrManager, overrideLeaveDecision);
router.post('/:id/withdraw', withdrawLeaveRequest);
router.post('/:id/cancel', requireAdminOrHrManager, cancelLeaveRequest);

export { router as leaveRouter };
export default router;
