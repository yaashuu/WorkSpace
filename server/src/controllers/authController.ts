import { Request, Response, NextFunction } from 'express';
import { loginSchema, changePasswordSchema } from '../validations/auth';
import { User, toUserProfile } from '../models/User';
import { HrAuditLog } from '../models/HrAuditLog';
import { hashPassword } from '../utils/password';
import { signToken } from '../utils/jwt';
import { AppError } from '../errors/AppError';

export const register = async (_req: Request, _res: Response, next: NextFunction): Promise<void> => {
  next(
    new AppError(
      'Public registration is disabled. Please contact an administrator or HR manager to create an account.',
      403,
      'PUBLIC_REGISTRATION_DISABLED'
    )
  );
};

export const login = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const validatedData = loginSchema.parse(req.body);

    const user = await User.findOne({ email: validatedData.email });
    if (!user) {
      throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
    }

    const isMatch = await user.comparePassword(validatedData.password);
    if (!isMatch) {
      throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
    }

    if (!user.isActive) {
      throw new AppError(
        'Your account has been deactivated. Please contact support.',
        403,
        'ACCOUNT_INACTIVE'
      );
    }

    const token = signToken({
      userId: user._id.toString(),
      email: user.email,
      globalRole: user.globalRole,
    });

    res.status(200).json({
      success: true,
      data: {
        user: toUserProfile(user),
        token,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

export const getMe = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (!req.user) {
      throw new AppError('Authentication required', 401, 'UNAUTHORIZED');
    }

    res.status(200).json({
      success: true,
      data: {
        user: toUserProfile(req.user),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

export const changePassword = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.user) {
      throw new AppError('Authentication required', 401, 'UNAUTHORIZED');
    }

    const validatedData = changePasswordSchema.parse(req.body);

    const isCurrentValid = await req.user.comparePassword(validatedData.currentPassword);
    if (!isCurrentValid) {
      throw new AppError('Current password is incorrect', 400, 'INVALID_CURRENT_PASSWORD');
    }

    if (validatedData.currentPassword === validatedData.newPassword) {
      throw new AppError(
        'New password must be different from your current password',
        400,
        'SAME_PASSWORD'
      );
    }

    const wasForcedReset = Boolean(req.user.mustChangePassword);
    req.user.passwordHash = await hashPassword(validatedData.newPassword);
    req.user.mustChangePassword = false;
    await req.user.save();

    await HrAuditLog.create({
      actorId: req.user._id,
      targetUserId: req.user._id,
      action: 'PASSWORD_CHANGED',
      entityType: 'USER',
      entityId: req.user._id,
      metadata: {
        forcedFirstLoginChange: wasForcedReset,
      },
    });

    res.status(200).json({
      success: true,
      data: {
        message: 'Password updated successfully',
        user: toUserProfile(req.user),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};
