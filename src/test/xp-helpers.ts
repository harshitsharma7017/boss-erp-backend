import { randomUUID } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import type { MealSlot } from '../contract';
import { MealLog } from '../models/meal-log';
import { Notification } from '../models/notification';
import { XpEvent } from '../models/xp-event';
import { XpStats } from '../models/xp-stats';
import { Notifier } from '../services/notifier';
import { RecordingJobQueue } from './recording-queue';

/** 10:00 IST on Friday 2026-12-18. Injected everywhere, so the tests do not depend on the real date. */
export const XP_NOW = new Date('2026-12-18T04:30:00Z');
export const XP_TODAY = '2026-12-18';

export function xpDeps() {
  const queue = new RecordingJobQueue();
  const errors: unknown[] = [];
  return {
    queue,
    errors,
    deps: { notifier: new Notifier(queue), logger: { error: (e: unknown) => errors.push(e) } },
  };
}

/** A saved (or draft) meal. `createdAt` orders the meals of a day. */
export async function insertMeal(
  memberId: Types.ObjectId | string,
  date: string,
  over: { slot?: MealSlot; status?: 'logged' | 'draft'; createdAt?: Date } = {},
) {
  return MealLog.create({
    memberId,
    clientId: randomUUID(),
    date,
    slot: over.slot ?? 'lunch',
    status: over.status ?? 'logged',
    source: 'manual',
    items: [],
    totals: { kcal: 400, proteinG: 20, carbsG: 50, fatG: 10 },
    ...(over.createdAt ? { createdAt: over.createdAt } : {}),
  });
}

/** Raw documents shaped like phase F's collections (so no F code is needed). */
export async function insertBadge(
  memberId: Types.ObjectId | string,
  badgeId: string,
  awardedAt: Date,
) {
  await mongoose.connection.collection('badge_awards').insertOne({
    memberId: new Types.ObjectId(String(memberId)),
    badgeId,
    awardedAt,
    rulesVersion: 1,
  });
}
export async function insertMeasurement(memberId: Types.ObjectId | string, date: string) {
  await mongoose.connection.collection('body_measurements').insertOne({
    memberId: new Types.ObjectId(String(memberId)),
    date,
    weightKg: 70,
  });
}
export async function dropRawCollections() {
  for (const name of ['badge_awards', 'body_measurements']) {
    await mongoose.connection
      .collection(name)
      .drop()
      .catch(() => undefined);
  }
}

/** The ledger as comparable rows. */
export async function ledger(memberId: Types.ObjectId | string) {
  const rows = await XpEvent.find({ memberId }).lean();
  return rows
    .map((r) => ({ source: r.source, ref: r.ref, date: r.date, xp: r.xp }))
    .sort((a, b) => `${a.source}${a.ref}`.localeCompare(`${b.source}${b.ref}`));
}
export const statsOf = (memberId: Types.ObjectId | string) => XpStats.findOne({ memberId }).lean();
export const levelUps = (memberId: Types.ObjectId | string) =>
  Notification.find({ userId: memberId, type: 'level_up' }).lean();
export const syncXpIndexes = () => Promise.all([XpEvent.syncIndexes(), XpStats.syncIndexes()]);
