import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { loadEnv, type Env } from '../config/env';
import { connectDb, disconnectDb } from '../lib/db';

export function testEnv(overrides: Record<string, string | undefined> = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    JWT_SECRET: 'test-secret-test-secret-test-secret-123',
    SCAN_QR_SECRET: 'test-scan-secret-test-scan-secret-123',
    ...overrides,
  });
}

/** Connects to a fresh database on the shared in-memory replica set. */
export async function connectTestDb(): Promise<void> {
  const base = process.env.TEST_MONGO_URI;
  if (!base) throw new Error('TEST_MONGO_URI not set; run via vitest');
  const url = new URL(base);
  url.pathname = `/test_${randomUUID().replace(/-/g, '')}`;
  await connectDb(url.toString());
}

export async function closeTestDb(): Promise<void> {
  await mongoose.connection.dropDatabase();
  await disconnectDb();
}
