import type { Express } from 'express';
import request from 'supertest';
import { hashPassword } from '../lib/password';
import { User } from '../models/user';

export type TestRole = 'owner' | 'admin' | 'trainer' | 'member';

export const PHONES: Record<TestRole, string> = {
  owner: '+919000000001',
  admin: '+919000000002',
  trainer: '+919000000003',
  member: '+919000000004',
};

export const TEST_PASSWORD = 'correct-horse-battery';
export const emailFor = (role: TestRole) => `${role}@boss.test`;

let hashPromise: Promise<string> | undefined;
const testHash = () => (hashPromise ??= hashPassword(TEST_PASSWORD));

export async function createUser(
  role: TestRole,
  extra: Partial<{
    status: 'active' | 'suspended';
    firstName: string;
    email: string;
    mustChangePassword: boolean;
    phone: string | null;
  }> = {},
) {
  return User.create({
    role,
    firstName: extra.firstName ?? role,
    email: extra.email ?? emailFor(role),
    passwordHash: await testHash(),
    mustChangePassword: extra.mustChangePassword ?? false,
    // Phone is unique, so extra users of one role pass phone: null.
    ...(extra.phone === null ? {} : { phone: extra.phone ?? PHONES[role] }),
    gender: 'other',
    status: extra.status ?? 'active',
  });
}

/** Posts to /auth/login the way the web app does: csrf cookie first, then the header. */
export async function login(
  agent: ReturnType<typeof request.agent>,
  email: string,
  password = TEST_PASSWORD,
) {
  const token = await csrfToken(agent);
  return agent.post('/api/auth/login').set('X-CSRF-Token', token).send({ email, password });
}

/** Logs in through the real endpoint; returns a cookie-keeping agent. */
export async function loginAs(app: Express, role: TestRole, email = emailFor(role)) {
  const agent = request.agent(app);
  const res = await login(agent, email);
  if (res.status !== 200) throw new Error(`login failed: ${res.status}`);
  return agent;
}

/** Fetches the csrf token for an agent (the cookie is stored on the agent). */
export async function csrfToken(agent: ReturnType<typeof request.agent>): Promise<string> {
  const res = await agent.get('/api/auth/csrf');
  return res.body.csrfToken as string;
}
