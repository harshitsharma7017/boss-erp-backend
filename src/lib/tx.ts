import mongoose, { type ClientSession } from 'mongoose';

/** Runs `fn` in a transaction (retried on transient errors, so keep slow work like hashing outside). */
export async function withTx<T>(fn: (s: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let out: T;
    await session.withTransaction(async () => {
      out = await fn(session);
    });
    return out!;
  } finally {
    await session.endSession();
  }
}
