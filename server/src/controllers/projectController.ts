import { Request, Response, NextFunction } from 'express';
import { isValidObjectId, Types } from 'mongoose';
import {
  Project,
  toProjectResponse,
  toPublicProjectMetadata,
} from '../models/Project';
import { ProjectMembership } from '../models/ProjectMembership';
import { Conversation } from '../models/Conversation';
import { ActivityLog } from '../models/ActivityLog';
import { User } from '../models/User';
import {
  createProjectSchema,
  updateProjectSchema,
  updateVisibilitySchema,
  assignManagerSchema,
} from '../validations/project';
import { withTransaction, checkTransactionSupport } from '../utils/transaction';
import { withManagerLock } from '../utils/managerLock';
import { AppError } from '../errors/AppError';

export const createProject = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const validatedData = createProjectSchema.parse(req.body);
    const normalizedKey = validatedData.key.toUpperCase().trim();

    const project = await withManagerLock([validatedData.primaryManagerId], async () => {
      let createdProjectId: Types.ObjectId | null = null;
      let createdMembershipId: Types.ObjectId | null = null;
      let createdActivityId: Types.ObjectId | null = null;
      let createdConversationId: Types.ObjectId | null = null;

      try {
        return await withTransaction(async (session) => {
          createdProjectId = null;
          createdMembershipId = null;
          createdActivityId = null;
          createdConversationId = null;

          const sessionOptions = session ? { session } : {};

          // 1. Verify that the project key is unique inside the session
          const existingProject = await Project.findOne({ key: normalizedKey }).session(
            session ?? null
          );
          if (existingProject) {
            throw new AppError('A project with this key already exists', 409, 'DUPLICATE_KEY');
          }

          // 2. Validate the designated primary manager against current DB state
          const manager = await User.findById(validatedData.primaryManagerId).session(
            session ?? null
          );
          if (!manager) {
            throw new AppError('Designated primary manager not found', 404, 'USER_NOT_FOUND');
          }
          if (!manager.isActive) {
            throw new AppError('Designated primary manager account is inactive', 400, 'INACTIVE_USER');
          }
          if (manager.globalRole !== 'MANAGER') {
            throw new AppError(
              'Only active users with global role MANAGER can be designated as Primary Project Manager',
              400,
              'INVALID_PRIMARY_MANAGER'
            );
          }

          // Coordinate via shared atomic guard on the Manager User document
          const guardedManager = await User.findOneAndUpdate(
            { _id: manager._id, globalRole: 'MANAGER', isActive: true },
            { $inc: { managerAssignmentVersion: 1 } },
            { returnDocument: 'after', ...sessionOptions }
          );
          if (!guardedManager) {
            throw new AppError(
              'Designated primary manager is no longer an active Manager',
              409,
              'MANAGER_CONCURRENCY_CONFLICT'
            );
          }

          // 3. Atomically create the project, initial manager membership, activity log, and group chat
          const [newProject] = await Project.create(
            [
              {
                name: validatedData.name,
                key: normalizedKey,
                description: validatedData.description,
                visibility: 'PRIVATE', // Spec 4.1: newly created projects strictly default to PRIVATE
                status: 'ACTIVE',
                createdBy: req.user!._id,
                primaryManagerId: guardedManager._id,
              },
            ],
            sessionOptions
          );
          createdProjectId = newProject._id;

          const [membership] = await ProjectMembership.create(
            [
              {
                projectId: newProject._id,
                userId: guardedManager._id,
                role: 'MEMBER',
                status: 'ACTIVE',
                joinedAt: new Date(),
              },
            ],
            sessionOptions
          );
          createdMembershipId = membership._id;

          const [activity] = await ActivityLog.create(
            [
              {
                projectId: newProject._id,
                actorId: req.user!._id,
                action: 'PROJECT_CREATED',
                entityType: 'PROJECT',
                entityId: newProject._id,
                metadata: {
                  name: newProject.name,
                  key: newProject.key,
                  primaryManagerId: guardedManager._id,
                },
              },
            ],
            sessionOptions
          );
          createdActivityId = activity._id;

          const [conversation] = await Conversation.create(
            [
              {
                type: 'PROJECT_GROUP',
                projectId: newProject._id,
                participants: [req.user!._id, guardedManager._id],
                lastMessageAt: new Date(),
              },
            ],
            sessionOptions
          );
          createdConversationId = conversation._id;

          // Standalone defense-in-depth verification against external concurrent Manager mutations
          if (!session) {
            const managerStillEligible = await User.exists({
              _id: guardedManager._id,
              globalRole: 'MANAGER',
              isActive: true,
            });
            if (!managerStillEligible) {
              throw new AppError(
                'Designated primary manager was concurrently demoted or deactivated. Please retry.',
                409,
                'MANAGER_CONCURRENCY_CONFLICT'
              );
            }
          }

          return newProject;
        });
      } catch (txError) {
        const supportsTx = await checkTransactionSupport();
        if (!supportsTx) {
          if (createdConversationId) {
            await Conversation.deleteOne({ _id: createdConversationId }).catch(() => {});
          }
          if (createdActivityId) {
            await ActivityLog.deleteOne({ _id: createdActivityId }).catch(() => {});
          }
          if (createdMembershipId) {
            await ProjectMembership.deleteOne({ _id: createdMembershipId }).catch(() => {});
          }
          if (createdProjectId) {
            await Project.deleteOne({ _id: createdProjectId }).catch(() => {});
          }
        }
        throw txError;
      }
    });

    // Populate manager info for the response
    await project.populate('primaryManagerId', 'fullName email avatarUrl');

    res.status(201).json({
      success: true,
      data: {
        project: toProjectResponse(project),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

export const getProjects = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const user = req.user!;

    // Case 1: Organization Administrator lists all projects (public and private)
    if (user.globalRole === 'ADMIN') {
      const projects = await Project.find()
        .populate('primaryManagerId', 'fullName email avatarUrl')
        .sort({ createdAt: -1 });

      res.status(200).json({
        success: true,
        data: {
          projects: projects.map(toProjectResponse),
        },
        timestamp: new Date().toISOString(),
      });
      return;
    }

    // Case 2: Standard User:
    // a. Projects where the user is an active member or the primary manager (detailed access)
    const activeMemberships = await ProjectMembership.find({
      userId: user._id,
      status: 'ACTIVE',
    }).select('projectId');
    const memberProjectIds = activeMemberships.map((m) => m.projectId);

    const joinedProjects = await Project.find({
      $or: [{ _id: { $in: memberProjectIds } }, { primaryManagerId: user._id }],
    })
      .populate('primaryManagerId', 'fullName email avatarUrl')
      .sort({ createdAt: -1 });

    const joinedProjectIds = joinedProjects.map((p) => p._id);

    // b. Public active projects where the user is NOT a member (discoverable with limited metadata)
    const publicProjects = await Project.find({
      visibility: 'PUBLIC',
      status: 'ACTIVE',
      _id: { $nin: joinedProjectIds },
    })
      .populate('primaryManagerId', 'fullName avatarUrl')
      .sort({ createdAt: -1 });

    const publicWithCounts = await Promise.all(
      publicProjects.map(async (p) => {
        const count = await ProjectMembership.countDocuments({
          projectId: p._id,
          status: 'ACTIVE',
        });
        return toPublicProjectMetadata(p, count);
      })
    );

    res.status(200).json({
      success: true,
      data: {
        projects: [...joinedProjects.map(toProjectResponse), ...publicWithCounts],
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

export const getProjectById = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      throw new AppError('Invalid project identifier format', 400, 'INVALID_ID');
    }

    const project = await Project.findById(id).populate(
      'primaryManagerId',
      'fullName email avatarUrl'
    );
    if (!project) {
      throw new AppError('Project not found', 404, 'PROJECT_NOT_FOUND');
    }

    const user = req.user!;

    // Admins and the Primary Manager have full access
    const pmIdStr = project.primaryManagerId?._id
      ? project.primaryManagerId._id.toString()
      : project.primaryManagerId?.toString() ?? (project.populated?.('primaryManagerId')?.toString() || '');
    const isPrimaryManager = Boolean(pmIdStr && pmIdStr === user._id.toString());

    if (user.globalRole === 'ADMIN' || isPrimaryManager) {
      res.status(200).json({
        success: true,
        data: {
          project: toProjectResponse(project),
        },
        timestamp: new Date().toISOString(),
      });
      return;
    }

    // Check active membership
    const isMember = await ProjectMembership.exists({
      projectId: project._id,
      userId: user._id,
      status: 'ACTIVE',
    });

    if (isMember) {
      res.status(200).json({
        success: true,
        data: {
          project: toProjectResponse(project),
        },
        timestamp: new Date().toISOString(),
      });
      return;
    }

    // Non-member access:
    // If PRIVATE, project is invisible (404)
    if (project.visibility === 'PRIVATE') {
      throw new AppError('Project not found', 404, 'PROJECT_NOT_FOUND');
    }

    // If PUBLIC, return limited public metadata
    const activeMemberCount = await ProjectMembership.countDocuments({
      projectId: project._id,
      status: 'ACTIVE',
    });

    res.status(200).json({
      success: true,
      data: {
        project: toPublicProjectMetadata(project, activeMemberCount),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

export const updateProject = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      throw new AppError('Invalid project identifier format', 400, 'INVALID_ID');
    }

    const validatedData = updateProjectSchema.parse(req.body);

    const project = await Project.findById(id);
    if (!project) {
      throw new AppError('Project not found', 404, 'PROJECT_NOT_FOUND');
    }

    // Strictly apply only allowlisted fields: name, description, status
    if (validatedData.name !== undefined) {
      project.name = validatedData.name;
    }
    if (validatedData.description !== undefined) {
      project.description = validatedData.description;
    }
    if (validatedData.status !== undefined) {
      project.status = validatedData.status;
    }

    await project.save();
    await project.populate('primaryManagerId', 'fullName email avatarUrl');

    res.status(200).json({
      success: true,
      data: {
        project: toProjectResponse(project),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

export const updateVisibility = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      throw new AppError('Invalid project identifier format', 400, 'INVALID_ID');
    }

    const validatedData = updateVisibilitySchema.parse(req.body);

    const project = await Project.findById(id);
    if (!project) {
      throw new AppError('Project not found', 404, 'PROJECT_NOT_FOUND');
    }

    project.visibility = validatedData.visibility;
    await project.save();
    await project.populate('primaryManagerId', 'fullName email avatarUrl');

    res.status(200).json({
      success: true,
      data: {
        project: toProjectResponse(project),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

export const replacePrimaryManager = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      throw new AppError('Invalid project identifier format', 400, 'INVALID_ID');
    }

    const validatedData = assignManagerSchema.parse(req.body);
    const newManagerId = validatedData.primaryManagerId;

    const peekedProject = await Project.findById(id);
    if (!peekedProject) {
      throw new AppError('Project not found', 404, 'PROJECT_NOT_FOUND');
    }

    // Check if new manager is already the primary manager
    if (peekedProject.primaryManagerId.equals(newManagerId)) {
      throw new AppError(
        'User is already the primary manager for this project',
        400,
        'ALREADY_PRIMARY_MANAGER'
      );
    }

    const peekedOldManagerId = peekedProject.primaryManagerId;

    const updatedProject = await withManagerLock([peekedOldManagerId, newManagerId], async () => {
      let swappedOldManagerId: Types.ObjectId | null = null;
      let swappedNewManagerId: Types.ObjectId | null = null;
      let createdActivityId: Types.ObjectId | null = null;

      try {
        return await withTransaction(async (session) => {
          swappedOldManagerId = null;
          swappedNewManagerId = null;
          createdActivityId = null;

          const sessionOptions = session ? { session } : {};

          const project = await Project.findById(id).session(session ?? null);
          if (!project) {
            throw new AppError('Project not found', 404, 'PROJECT_NOT_FOUND');
          }

          if (project.primaryManagerId.equals(newManagerId)) {
            throw new AppError(
              'User is already the primary manager for this project',
              400,
              'ALREADY_PRIMARY_MANAGER'
            );
          }

          if (!project.primaryManagerId.equals(peekedOldManagerId)) {
            throw new AppError(
              'Concurrent manager reassignment detected. Please reload and retry.',
              409,
              'CONFLICT'
            );
          }

          // Validate incoming manager inside lock + transaction session
          const newManager = await User.findById(newManagerId).session(session ?? null);
          if (!newManager) {
            throw new AppError('Designated new manager not found', 404, 'USER_NOT_FOUND');
          }
          if (!newManager.isActive) {
            throw new AppError('Designated new manager account is inactive', 400, 'INACTIVE_USER');
          }
          if (newManager.globalRole !== 'MANAGER') {
            throw new AppError(
              'Only active users with global role MANAGER can be assigned as Primary Project Manager',
              400,
              'INVALID_PRIMARY_MANAGER'
            );
          }

          // Coordinate via shared atomic guard on the incoming Manager User document
          const guardedNewManager = await User.findOneAndUpdate(
            { _id: newManager._id, globalRole: 'MANAGER', isActive: true },
            { $inc: { managerAssignmentVersion: 1 } },
            { returnDocument: 'after', ...sessionOptions }
          );
          if (!guardedNewManager) {
            throw new AppError(
              'Designated new manager is no longer an active Manager',
              409,
              'MANAGER_CONCURRENCY_CONFLICT'
            );
          }

          const oldManagerId = project.primaryManagerId;
          const oldManager = await User.findById(oldManagerId).session(session ?? null);

          // Optimistic concurrency control: ensure primaryManagerId hasn't changed concurrently
          const updated = await Project.findOneAndUpdate(
            { _id: project._id, primaryManagerId: oldManagerId },
            { primaryManagerId: guardedNewManager._id },
            { returnDocument: 'after', ...sessionOptions }
          );

          if (!updated) {
            throw new AppError(
              'Concurrent manager reassignment detected. Please reload and retry.',
              409,
              'CONFLICT'
            );
          }
          swappedOldManagerId = oldManagerId;
          swappedNewManagerId = guardedNewManager._id;

          // Demotion Policy (Spec 4.2):
          // 1. If outgoing manager is still active, retain membership as active regular employee (role: 'MEMBER', status: 'ACTIVE')
          if (oldManager && oldManager.isActive) {
            await ProjectMembership.findOneAndUpdate(
              { projectId: project._id, userId: oldManagerId },
              { role: 'MEMBER', status: 'ACTIVE' },
              { upsert: true, ...sessionOptions }
            );
          } else {
            // 2. If outgoing manager has been deactivated/ineligible, revoke membership
            await ProjectMembership.findOneAndUpdate(
              { projectId: project._id, userId: oldManagerId },
              { status: 'REVOKED' },
              sessionOptions
            );
          }

          // 3. Incoming manager: ensure membership exists and is active
          await ProjectMembership.findOneAndUpdate(
            { projectId: project._id, userId: guardedNewManager._id },
            { role: 'MEMBER', status: 'ACTIVE', joinedAt: new Date() },
            { upsert: true, ...sessionOptions }
          );

          // 4. Audit Logging (Spec 4.2): Record ActivityLog entry of type 'MANAGER_REPLACED'
          const [activity] = await ActivityLog.create(
            [
              {
                projectId: project._id,
                actorId: req.user!._id,
                action: 'MANAGER_REPLACED',
                entityType: 'PROJECT',
                entityId: project._id,
                metadata: {
                  previousManagerId: oldManagerId,
                  newManagerId: guardedNewManager._id,
                },
              },
            ],
            sessionOptions
          );
          createdActivityId = activity._id;

          // 5. Synchronize project conversation participants (Spec 7.1)
          await Conversation.updateOne(
            { type: 'PROJECT_GROUP', projectId: project._id },
            { $addToSet: { participants: guardedNewManager._id } },
            sessionOptions
          );

          // Standalone defense-in-depth verification against external concurrent Manager mutations
          if (!session) {
            const newManagerStillEligible = await User.exists({
              _id: guardedNewManager._id,
              globalRole: 'MANAGER',
              isActive: true,
            });
            if (!newManagerStillEligible) {
              throw new AppError(
                'Designated new manager was concurrently demoted or deactivated. Please retry.',
                409,
                'MANAGER_CONCURRENCY_CONFLICT'
              );
            }
          }

          return updated;
        });
      } catch (txError) {
        const supportsTx = await checkTransactionSupport();
        if (!supportsTx) {
          if (createdActivityId) {
            await ActivityLog.deleteOne({ _id: createdActivityId }).catch(() => {});
          }
          if (swappedOldManagerId && swappedNewManagerId) {
            await Project.updateOne(
              { _id: peekedProject._id, primaryManagerId: swappedNewManagerId },
              { $set: { primaryManagerId: swappedOldManagerId } }
            ).catch(() => {});
          }
        }
        throw txError;
      }
    });

    await updatedProject.populate('primaryManagerId', 'fullName email avatarUrl');

    res.status(200).json({
      success: true,
      data: {
        project: toProjectResponse(updatedProject),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};
