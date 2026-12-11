import type { Express } from 'express';
import type request from 'supertest';
import { COVER_RULES, SETTINGS, SHIFT_TYPES } from '../seed/fixtures/roster';
import { AuditLog } from '../models/audit-log';
import { CoverRule } from '../models/cover-rule';
import { RosterEntry } from '../models/roster-entry';
import { Settings } from '../models/settings';
import { ShiftType } from '../models/shift-type';
import { User } from '../models/user';
import { csrfToken, createUser, loginAs, type TestRole } from './auth-helpers';

/** Creates indexes and inserts the default shift types, settings and cover rules. */
export async function seedRosterBasics() {
  await Promise.all([
    ShiftType.syncIndexes(),
    Settings.syncIndexes(),
    CoverRule.syncIndexes(),
    RosterEntry.syncIndexes(),
  ]);
  await Promise.all([
    ShiftType.deleteMany({}),
    Settings.deleteMany({}),
    CoverRule.deleteMany({}),
    RosterEntry.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
  await ShiftType.insertMany(SHIFT_TYPES);
  await Settings.insertMany([SETTINGS]);
  await CoverRule.insertMany(COVER_RULES);
}

export const trainerEmail = (name: string) => `${name.toLowerCase()}@boss.test`;

/** Creates the trainer, or returns the existing one, so tests can share users. */
export async function createTrainer(firstName: string) {
  const existing = await User.findOne({ email: trainerEmail(firstName) });
  if (existing) return existing;
  return createUser('trainer', { firstName, email: trainerEmail(firstName), phone: null });
}

type Agent = ReturnType<typeof request.agent>;

/** Sends a write with the CSRF header, the way the web app does. */
export async function send(
  agent: Agent,
  method: 'put' | 'delete' | 'post' | 'patch',
  url: string,
  body?: object,
) {
  const token = await csrfToken(agent);
  const req = agent[method](url).set('X-CSRF-Token', token);
  return body ? req.send(body) : req;
}

export async function ownerAgent(app: Express) {
  return loginAs(app, 'owner');
}
export type { TestRole };
