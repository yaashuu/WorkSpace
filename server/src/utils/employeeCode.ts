import { ClientSession } from 'mongoose';
import { Counter } from '../models/Counter';
import { EmployeeProfile } from '../models/EmployeeProfile';

const EMPLOYEE_CODE_COUNTER_ID = 'employeeCode';
const EMPLOYEE_CODE_PREFIX = 'EMP-';

/**
 * Formats a positive integer into a canonical employee code (e.g., EMP-0001).
 */
export const formatEmployeeCode = (sequenceNumber: number): string => {
  return `${EMPLOYEE_CODE_PREFIX}${String(sequenceNumber).padStart(4, '0')}`;
};

/**
 * Scans existing employeeCode values to find the highest numeric suffix
 * so the counter never starts behind pre-existing/migrated records.
 */
const getMaxExistingEmployeeSequence = async (session?: ClientSession | null): Promise<number> => {
  const existing = await EmployeeProfile.find({ employeeCode: /^EMP-\d+$/ })
    .select('employeeCode')
    .session(session ?? null)
    .lean();

  let maxSeq = 0;
  for (const doc of existing) {
    const num = Number.parseInt(doc.employeeCode.slice(EMPLOYEE_CODE_PREFIX.length), 10);
    if (!Number.isNaN(num) && num > maxSeq) {
      maxSeq = num;
    }
  }
  return maxSeq;
};

/**
 * Atomically reserves and returns the next unique employee code.
 * Uses MongoDB atomic $inc on the Counter collection, avoiding count-based race conditions.
 */
export const generateNextEmployeeCode = async (
  session?: ClientSession | null
): Promise<string> => {
  const sessionOpts = session ? { session } : {};

  // Ensure counter exists and is initialized at least to max existing sequence
  const existingCounter = await Counter.findById(EMPLOYEE_CODE_COUNTER_ID)
    .session(session ?? null)
    .lean();

  if (!existingCounter) {
    const maxExisting = await getMaxExistingEmployeeSequence(session);
    try {
      await Counter.updateOne(
        { _id: EMPLOYEE_CODE_COUNTER_ID },
        { $setOnInsert: { seq: maxExisting } },
        { upsert: true, ...sessionOpts }
      );
    } catch (err: unknown) {
      // Ignore duplicate key race during first-ever counter creation
      if ((err as { code?: number }).code !== 11000) {
        throw err;
      }
    }
  }

  const counterDoc = await Counter.findOneAndUpdate(
    { _id: EMPLOYEE_CODE_COUNTER_ID },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after', ...sessionOpts }
  );

  return formatEmployeeCode(counterDoc.seq);
};

/**
 * Syncs the employeeCode counter floor upward if manual/seeded codes exist beyond current seq.
 */
export const syncEmployeeCodeCounterFloor = async (
  session?: ClientSession | null
): Promise<void> => {
  const sessionOpts = session ? { session } : {};
  const maxExisting = await getMaxExistingEmployeeSequence(session);
  await Counter.findOneAndUpdate(
    { _id: EMPLOYEE_CODE_COUNTER_ID },
    { $max: { seq: maxExisting } },
    { upsert: true, returnDocument: 'after', ...sessionOpts }
  );
};
