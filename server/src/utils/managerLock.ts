import { Types } from 'mongoose';

type LockKey = string;

const activeQueues = new Map<LockKey, Promise<void>>();

const acquireKeyLock = async (key: LockKey): Promise<() => void> => {
  const previous = activeQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(
    () => current,
    () => current
  );
  activeQueues.set(key, tail);

  await previous;

  return () => {
    release();
    if (activeQueues.get(key) === tail) {
      activeQueues.delete(key);
    }
  };
};

/**
 * Normalizes, deduplicates, and lexicographically sorts user/manager IDs before acquiring
 * per-ID async mutexes to guarantee deadlock-free serialization of concurrent operations
 * affecting the same Manager or relationship chain within a Node process.
 */
export async function withManagerLock<T>(
  ids: Array<string | Types.ObjectId | null | undefined>,
  operation: () => Promise<T>
): Promise<T> {
  const normalizedKeys = Array.from(
    new Set(
      ids
        .filter((id): id is string | Types.ObjectId => id !== null && id !== undefined && id !== '')
        .map((id) => id.toString())
    )
  ).sort();

  if (normalizedKeys.length === 0) {
    return operation();
  }

  const releases: Array<() => void> = [];
  try {
    for (const key of normalizedKeys) {
      const release = await acquireKeyLock(key);
      releases.push(release);
    }
    return await operation();
  } finally {
    for (let i = releases.length - 1; i >= 0; i--) {
      releases[i]();
    }
  }
}
