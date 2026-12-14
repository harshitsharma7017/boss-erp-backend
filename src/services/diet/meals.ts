import mongoose, { isValidObjectId } from 'mongoose';
import type { CreateMeal, Meal, UpdateMeal } from '../../contract';
import { mealDateAllowed } from '../../domain/diet/dates';
import { MEAL_DRAFT_TTL_HOURS, MEAL_PHOTO_RETENTION_DAYS } from '../../domain/diet/constants';
import { nextSource, normaliseItem, sumItems, type DietItem } from '../../domain/diet/totals';
import { todayIst } from '../../domain/roster-rules/week';
import { HttpError } from '../../lib/http-error';
import { MealLog } from '../../models/meal-log';
import { Media } from '../../models/media';
import type { MediaStore } from '../media/store';
import { oneMealDto } from './dto';
import { dropMediaById } from './media';

export interface MealDeps {
  now: Date;
  mediaBase: string;
  store: MediaStore;
  logger: { warn: (o: object, m: string) => void };
}

const notFound = () => new HttpError(404, 'Meal not found', 'meal_not_found');
const DAY_MS = 86_400_000;

export const draftExpiry = (now: Date) =>
  new Date(now.getTime() + MEAL_DRAFT_TTL_HOURS * 3_600_000);

const toItems = (items: UpdateMeal['items']): DietItem[] =>
  items.map((i) => normaliseItem(i as DietItem));

/** Another member's id, an invalid id and an expired draft are all the same 404. */
async function findOwn(memberId: string, id: string, now: Date) {
  if (!isValidObjectId(id)) throw notFound();
  const row = await MealLog.findOne({ _id: id, memberId });
  if (!row) throw notFound();
  if (row.status === 'draft' && row.draftExpiresAt && row.draftExpiresAt <= now) throw notFound();
  return row;
}

/** A manual meal. A replay with the same clientId returns the stored meal and creates nothing. */
export async function createMeal(
  memberId: string,
  input: CreateMeal,
  d: MealDeps,
): Promise<{ meal: Meal; created: boolean }> {
  const existing = await MealLog.findOne({ memberId, clientId: input.clientId }).lean();
  if (existing) return { meal: await oneMealDto(existing, d.mediaBase), created: false };
  if (!mealDateAllowed(input.date, todayIst(d.now))) {
    throw new HttpError(400, 'Meals can only be added for the last 7 days', 'date_not_allowed');
  }
  const items = toItems(input.items);
  try {
    const row = await MealLog.create({
      memberId,
      clientId: input.clientId,
      date: input.date,
      slot: input.slot,
      customLabel: input.slot === 'custom' ? (input.customLabel ?? null) : null,
      status: 'logged',
      source: 'manual',
      items,
      totals: sumItems(items),
    });
    return { meal: await oneMealDto(row.toObject(), d.mediaBase), created: true };
  } catch (e) {
    if ((e as { code?: number }).code === 11000) {
      const winner = await MealLog.findOne({ memberId, clientId: input.clientId }).lean();
      if (winner) return { meal: await oneMealDto(winner, d.mediaBase), created: false };
    }
    throw e;
  }
}

/** Saves edits. A draft becomes logged here, and only now does its photo get its 30 day life. */
export async function updateMeal(
  memberId: string,
  id: string,
  input: UpdateMeal,
  d: MealDeps,
): Promise<Meal> {
  const row = await findOwn(memberId, id, d.now);
  const today = todayIst(d.now);
  if (!mealDateAllowed(row.date, today)) {
    throw new HttpError(409, 'Meals older than 7 days cannot be changed', 'meal_locked');
  }
  if (!mealDateAllowed(input.date, today)) {
    throw new HttpError(400, 'Meals can only be set within the last 7 days', 'date_not_allowed');
  }
  const stored = row.items.map((i) => normaliseItem(i as DietItem));
  const items = toItems(input.items);
  const wasDraft = row.status === 'draft';

  row.source = nextSource(row.source, stored, items);
  row.items = items as never;
  row.totals = sumItems(items);
  row.date = input.date;
  row.slot = input.slot;
  row.customLabel = input.slot === 'custom' ? (input.customLabel ?? null) : null;

  if (!wasDraft) {
    await row.save();
  } else {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        row.status = 'logged';
        row.draftExpiresAt = null;
        if (row.photoMediaId) {
          const media = await Media.findOne(
            { _id: row.photoMediaId, ownerId: memberId, status: 'pending' },
            null,
            { session },
          );
          if (media) {
            media.status = 'attached';
            media.attachedTo = { type: 'meal', id: row._id };
            media.expiresAt = new Date(
              media.createdAt.getTime() + MEAL_PHOTO_RETENTION_DAYS * DAY_MS,
            );
            await media.save({ session });
          } else {
            row.photoMediaId = null;
          }
        }
        await row.save({ session });
      });
    } finally {
      await session.endSession();
    }
  }
  return oneMealDto(row.toObject(), d.mediaBase);
}

/** Delete (or Discard for a draft). Allowed for any date. The photo files go at once. */
export async function deleteMeal(memberId: string, id: string, d: MealDeps): Promise<void> {
  if (!isValidObjectId(id)) throw notFound();
  const row = await MealLog.findOneAndDelete({ _id: id, memberId }).lean();
  if (!row) throw notFound();
  await dropMediaById(row.photoMediaId, d.store, d.logger);
}
