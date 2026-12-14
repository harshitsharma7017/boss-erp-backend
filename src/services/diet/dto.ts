import type { Types } from 'mongoose';
import type { Meal, MealSlot } from '../../contract';
import { Media } from '../../models/media';
import { MealLog } from '../../models/meal-log';
import { mediaDto } from '../feed/dto';

const SLOT_ORDER: Record<MealSlot, number> = { breakfast: 0, lunch: 1, dinner: 2, custom: 3 };

type MealRow = Awaited<ReturnType<typeof loadDay>>[number];
type PhotoMap = Map<string, Parameters<typeof mediaDto>[1]>;

/** A member's meals for one day (drafts included), by slot and then by time. */
export async function loadDay(memberId: string, date: string) {
  const rows = await MealLog.find({ memberId, date }).sort({ createdAt: 1, _id: 1 }).lean();
  return rows.sort((a, b) => SLOT_ORDER[a.slot] - SLOT_ORDER[b.slot]);
}

/** One `$in` lookup for every photo on the page. A photo the sweep already deleted is simply absent. */
export async function loadPhotos(rows: readonly { photoMediaId?: Types.ObjectId | null }[]) {
  const ids = rows.flatMap((r) => (r.photoMediaId ? [r.photoMediaId] : []));
  const photos: PhotoMap = new Map();
  if (ids.length === 0) return photos;
  const media = await Media.find({ _id: { $in: ids }, status: { $ne: 'deleted' } }).lean();
  for (const m of media) photos.set(String(m._id), m as never);
  return photos;
}

/** Only what the member needs: no memberId, no aiModel, no storage keys. */
export function mealDto(row: MealRow, photos: PhotoMap, base: string): Meal {
  const photo = row.photoMediaId ? photos.get(String(row.photoMediaId)) : undefined;
  return {
    id: String(row._id),
    date: row.date,
    slot: row.slot,
    customLabel: row.customLabel ?? null,
    status: row.status,
    source: row.source,
    items: row.items.map((i) => ({
      name: i.name,
      portion: i.portion ?? '',
      grams: i.grams ?? null,
      kcal: i.kcal,
      proteinG: i.proteinG,
      carbsG: i.carbsG,
      fatG: i.fatG,
      confidence: i.confidence ?? null,
      fromLabel: !!i.fromLabel,
    })),
    totals: {
      kcal: row.totals?.kcal ?? 0,
      proteinG: row.totals?.proteinG ?? 0,
      carbsG: row.totals?.carbsG ?? 0,
      fatG: row.totals?.fatG ?? 0,
    },
    photo: photo ? mediaDto(String(row.photoMediaId), photo, base) : null,
    note: row.aiNote ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** A single meal as the API returns it. */
export async function oneMealDto(row: MealRow, base: string): Promise<Meal> {
  return mealDto(row, await loadPhotos([row]), base);
}
