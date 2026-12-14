import type { Types } from 'mongoose';
import type { EstimateConfidence, MealSlot, MealSource } from '../../contract';
import { MEAL_PHOTO_RETENTION_DAYS } from '../../domain/diet/constants';
import { sumItems, type DietItem } from '../../domain/diet/totals';
import { addDays, todayIst } from '../../domain/roster-rules/week';
import { KIND, oid } from './ids';
import { seedClientId } from './feed';
import { byKey } from './users';

const item = (
  name: string,
  portion: string,
  grams: number | null,
  kcal: number,
  proteinG: number,
  carbsG: number,
  fatG: number,
  confidence: EstimateConfidence | null = null,
): DietItem => ({
  name,
  portion,
  grams,
  kcal,
  proteinG,
  carbsG,
  fatG,
  confidence,
  fromLabel: false,
});

export interface MealFixture {
  _id: Types.ObjectId;
  memberId: Types.ObjectId;
  clientId: string;
  date: string;
  slot: MealSlot;
  customLabel: null;
  status: 'logged';
  source: MealSource;
  items: DietItem[];
  totals: ReturnType<typeof sumItems>;
  /** Index into the processed seed images when the meal has a photo; null otherwise. */
  photoSeed: number | null;
  aiModel: string | null;
  aiNote: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Aarav's diary for the seed day (1,000 kcal against the default 2,000) and the day before. Diya has none. */
export function buildMeals(now: Date): MealFixture[] {
  const today = todayIst(now);
  const aarav = byKey('aarav')._id;
  const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);
  const meal = (
    n: number,
    date: string,
    slot: MealSlot,
    source: MealSource,
    items: DietItem[],
    when: string,
    photoSeed: number | null = null,
  ): MealFixture => ({
    _id: oid(KIND.meal, n),
    memberId: aarav,
    clientId: seedClientId(KIND.meal, n),
    date,
    slot,
    customLabel: null,
    status: 'logged',
    source,
    items,
    totals: sumItems(items),
    photoSeed,
    aiModel: source === 'ai' ? 'seed' : null,
    aiNote: source === 'ai' ? 'Seeded sample: oil in the dal is hard to judge.' : null,
    createdAt: at(date, when) > now ? now : at(date, when),
    updatedAt: at(date, when) > now ? now : at(date, when),
  });
  return [
    meal(
      1,
      today,
      'breakfast',
      'manual',
      [
        item('Poha', '1 plate (~180 g)', 180, 270, 5, 45, 8),
        item('Masala chai', '1 cup', 150, 80, 2, 10, 3),
      ],
      '08:00',
    ),
    meal(
      2,
      today,
      'lunch',
      'ai',
      [
        item('Roti', '2 medium (~80 g)', 80, 240, 8, 48, 3, 'high'),
        item('Dal tadka', '1 katori (~150 g)', 150, 180, 9, 24, 5, 'medium'),
        item('Jeera rice', '1 cup cooked (~150 g)', 150, 230, 4.5, 45, 3.5, 'medium'),
      ],
      '13:00',
      3,
    ),
    meal(
      3,
      addDays(today, -1),
      'dinner',
      'manual',
      [item('Paneer bhurji with 2 roti', '1 plate', null, 620, 28, 52, 32)],
      '20:30',
    ),
  ];
}

/** The meal photo lives 30 days from the meal. */
export const mealPhotoExpiry = (m: MealFixture): Date =>
  new Date(m.createdAt.getTime() + MEAL_PHOTO_RETENTION_DAYS * 86_400_000);
