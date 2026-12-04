import mongoose, { ClientSession } from 'mongoose';

let isReplicaSetCached: boolean | null = null;

/**
 * Checks whether the connected MongoDB instance is part of a replica set
 * and therefore supports multi-document transactions.
 */
export const checkTransactionSupport = async (): Promise<boolean> => {
  if (isReplicaSetCached !== null) {
    return isReplicaSetCached;
  }

  try {
    const admin = mongoose.connection.db?.admin();
    if (!admin) {
      return false;
    }
    const status = await admin.serverStatus();
    isReplicaSetCached = !!status.repl;
    return isReplicaSetCached;
  } catch {
    isReplicaSetCached = false;
    return false;
  }
};

const MAX_TRANSIENT_RETRIES = 4;

const isTransientTransactionError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as {
    code?: number;
    codeName?: string;
    errorLabels?: string[];
    hasErrorLabel?: (label: string) => boolean;
  };
  if (typeof err.hasErrorLabel === 'function' && err.hasErrorLabel('TransientTransactionError')) {
    return true;
  }
  if (Array.isArray(err.errorLabels) && err.errorLabels.includes('TransientTransactionError')) {
    return true;
  }
  return err.code === 112 || err.codeName === 'WriteConflict';
};

/**
 * Executes an operation inside a MongoDB transaction when supported.
 *
 * On replica sets, transient WriteConflict errors (which arise when concurrent
 * transactions coordinate through a shared guard document) are automatically retried
 * up to MAX_TRANSIENT_RETRIES times so callers evaluate against committed state.
 *
 * If the MongoDB deployment is a standalone instance (common in local dev),
 * transactions are not supported by the database engine and the operation executes
 * with session = null.
 */
export async function withTransaction<T>(
  operation: (session: ClientSession | null) => Promise<T>
): Promise<T> {
  const isReplicaSet = await checkTransactionSupport();

  if (!isReplicaSet) {
    // Standalone MongoDB node: Transactions cannot be used
    return operation(null);
  }

  for (let attempt = 1; attempt <= MAX_TRANSIENT_RETRIES; attempt++) {
    const session = await mongoose.startSession();
    try {
      session.startTransaction();
      const result = await operation(session);
      await session.commitTransaction();
      return result;
    } catch (error) {
      if (session.inTransaction()) {
        await session.abortTransaction();
      }
      if (isTransientTransactionError(error) && attempt < MAX_TRANSIENT_RETRIES) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 10));
        continue;
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }

  throw new Error('Transaction exceeded transient retry limit');
}
