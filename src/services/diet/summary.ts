import type { DietDay, DietSummary } from '../../contract';
import { dayViewable, mealDateAllowed } from '../../domain/diet/dates';
import { remaining, resolveGoals } from '../../domain/diet/goals';
import { dayTotals } from '../../domain/diet/totals';
import { todayIst } from '../../domain/roster-rules/week';
import { HttpError } from '../../lib/http-error';
import { MealLog } from '../../models/meal-log';
import { User } from '../../models/user';
import { loadDay, loadPhotos, mealDto } from './dto';
import { aiStatus } from './settings';
import type { NutritionAi } from './ai/types';

const goalsFor = async (memberId: string) => {
  const u = await User.findById(memberId, { nutritionGoals: 1 }).lean();
  return resolveGoals(u?.nutritionGoals ?? null);
};

/** Logged totals against the goals for one day. Powers both Home and the Diet page, so they cannot disagree. */
export async function daySummary(memberId: string, date: string): Promise<DietSummary> {
  const [meals, goals] = await Promise.all([
    MealLog.find({ memberId, date, status: 'logged' }, { totals: 1, status: 1 }).lean(),
    goalsFor(memberId),
  ]);
  const totals = dayTotals(meals as never);
  return { date, totals, goals, remaining: remaining(totals, goals), mealsLogged: meals.length };
}

export async function dietDay(
  memberId: string,
  date: string | undefined,
  now: Date,
  ai: NutritionAi,
  mediaBase: string,
): Promise<DietDay> {
  const today = todayIst(now);
  const day = date ?? today;
  if (!dayViewable(day, today)) {
    throw new HttpError(400, 'That day has not happened yet', 'date_in_future');
  }
  const [rows, goals, status] = await Promise.all([
    loadDay(memberId, day),
    goalsFor(memberId),
    aiStatus(memberId, ai, now),
  ]);
  const photos = await loadPhotos(rows);
  const meals = rows.map((r) => mealDto(r, photos, mediaBase));
  const totals = dayTotals(meals);
  return {
    date: day,
    today,
    editable: mealDateAllowed(day, today),
    meals,
    totals,
    goals,
    remaining: remaining(totals, goals),
    ai: status,
  };
}
