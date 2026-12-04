import { Router } from 'express';
import { register, login, getMe, changePassword } from '../controllers/authController';
import { authenticateAllowPendingPasswordChange } from '../middleware/auth';
import {
  loginLimiter,
  changePasswordLimiter,
  registerLimiter,
} from '../middleware/rateLimiter';

const router = Router();

router.post('/register', registerLimiter, register);
router.post('/login', loginLimiter, login);
router.get('/me', authenticateAllowPendingPasswordChange, getMe);
router.post(
  '/change-password',
  changePasswordLimiter,
  authenticateAllowPendingPasswordChange,
  changePassword
);

export { router as authRouter };
export default router;
