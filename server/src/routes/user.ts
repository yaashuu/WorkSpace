import { Router } from 'express';
import { getMe } from '../controllers/authController';
import { getEligibleManagers } from '../controllers/userController';
import {
  authenticate,
  authenticateAllowPendingPasswordChange,
  requireAdmin,
} from '../middleware/auth';

const router = Router();

router.get('/me', authenticateAllowPendingPasswordChange, getMe);
router.get('/eligible-managers', authenticate, requireAdmin, getEligibleManagers);

export { router as userRouter };
export default router;
