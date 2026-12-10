import type { Express } from 'express';
import request from 'supertest';
import { User } from '../models/user';

export const PHONES = {
  owner: '+919000000001',
  admin: '+919000000002',
  trainer: '+919000000003',
  member: '+919000000004',
} as const;

export const DEV_CODE = '123456';

export async function createUser(
  role: keyof typeof PHONES,
  extra: Partial<{ status: 'active' | 'suspended'; firstName: string }> = {},
) {
  return User.create({
    role,
    firstName: extra.firstName ?? role,
    phone: PHONES[role],
    gender: 'other',
    status: extra.status ?? 'active',
  });
}

/** Logs in through the real OTP verify endpoint using the dev code; returns a cookie-keeping agent. */
export async function loginAs(app: Express, role: keyof typeof PHONES) {
  const agent = request.agent(app);
  const res = await agent
    .post('/api/auth/otp/verify')
    .send({ phone: PHONES[role], code: DEV_CODE });
  if (res.status !== 200) throw new Error(`login failed: ${res.status}`);
  return agent;
}
