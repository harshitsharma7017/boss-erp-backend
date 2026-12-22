import { Types } from 'mongoose';
import {
  BADGE_IDS,
  PROGRESS_AI_CONSENT_VERSION,
  PROGRESS_WEEKS,
  type AddMeasurement,
  type Badges,
  type InsightLang,
  type InsightSet,
  type Measurement,
  type Progress,
  type ProgressAiEligibility,
} from '../../contract';
import { computeStreakStats, streakView } from '../../domain/checkins/streak';
import { dietAiEligibility } from '../../domain/diet/eligibility';
import { resolveGoals } from '../../domain/diet/goals';
import { adherence, type DayTotals } from '../../domain/progress/adherence';
import {
  buildInsightInput,
  sanitizeInsights,
  type ProgressFacts,
} from '../../domain/progress/insights';
import {
  distinctWeeks,
  measurementDateAllowed,
  measurementInRange,
  weightChange,
} from '../../domain/progress/measurements';
import { addDays, todayIst } from '../../domain/roster-rules/week';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { BadgeAward } from '../../models/badge-award';
import { BodyMeasurement } from '../../models/body-measurement';
import { CheckIn } from '../../models/check-in';
import { MealLog } from '../../models/meal-log';
import { ProgressInsight } from '../../models/progress-insight';
import { User } from '../../models/user';
import { InsightsAiError, type InsightsAi } from './ai/types';

type MeasurementDoc = {
  _id: unknown;
  date: string;
  weightKg: number;
  bodyFatPct?: number | null;
  waistCm?: number | null;
  recordedByRole: string;
};

export const measurementDto = (m: MeasurementDoc): Measurement => ({
  id: String(m._id),
  date: m.date,
  weightKg: m.weightKg,
  bodyFatPct: m.bodyFatPct ?? null,
  waistCm: m.waistCm ?? null,
  recordedByRole: m.recordedByRole === 'staff' ? 'staff' : 'member',
});

const insightDto = (i: {
  date: string;
  lang: string;
  items: { area: string; text?: string | null }[];
  nextStep: string;
}): InsightSet =>
  ({
    date: i.date,
    lang: i.lang,
    items: i.items.map((x) => ({ area: x.area, text: x.text ?? '' })),
    nextStep: i.nextStep,
  }) as InsightSet;

/** The last 26 weeks of measurements, oldest first. */
export async function recentMeasurements(memberId: string, today: string): Promise<Measurement[]> {
  const from = addDays(today, -(PROGRESS_WEEKS * 7 - 1));
  const rows = await BodyMeasurement.find({ memberId, date: { $gte: from, $lte: today } })
    .sort({ date: 1 })
    .lean();
  return rows.map(measurementDto);
}

export async function badgesFor(memberId: string): Promise<Badges> {
  const awards = await BadgeAward.find({ memberId }, { badgeId: 1, awardedAt: 1 }).lean();
  const byId = new Map(awards.map((a) => [a.badgeId, a.awardedAt]));
  const badges = BADGE_IDS.map((id) => {
    const at = byId.get(id);
    return { id, earned: at !== undefined, awardedAt: at ? at.toISOString() : null };
  });
  return { badges, earned: badges.filter((b) => b.earned).length, total: BADGE_IDS.length };
}

/** Per-day totals of saved meals in [from, today]. */
export async function mealDayTotals(memberId: string, from: string, today: string) {
  const rows = await MealLog.aggregate<{ _id: string; kcal: number; proteinG: number }>([
    {
      $match: {
        memberId: new Types.ObjectId(memberId),
        status: 'logged',
        date: { $gte: from, $lte: today },
      },
    },
    {
      $group: {
        _id: '$date',
        kcal: { $sum: '$totals.kcal' },
        proteinG: { $sum: '$totals.proteinG' },
      },
    },
  ]);
  return rows.map((r): DayTotals => ({ date: r._id, kcal: r.kcal, proteinG: r.proteinG }));
}

function eligibilityOf(dob: Date | null | undefined, today: string): ProgressAiEligibility {
  const e = dietAiEligibility({ dateOfBirth: dob }, today);
  return e.ok ? 'ok' : e.reason;
}

/** The numbers behind the progress view and the AI insights. Aggregates only. */
async function factsFor(memberId: string, today: string, measurements: Measurement[]) {
  const [dates, user, meals] = await Promise.all([
    CheckIn.distinct('date', { memberId, voidedAt: null }) as Promise<string[]>,
    User.findById(memberId, { nutritionGoals: 1, dateOfBirth: 1, progressAiConsent: 1 }).lean(),
    mealDayTotals(memberId, addDays(today, -29), today),
  ]);
  const from30 = addDays(today, -29);
  const from60 = addDays(today, -59);
  const visits30 = dates.filter((d) => d >= from30 && d <= today).length;
  const visitsPrev30 = dates.filter((d) => d >= from60 && d < from30).length;
  const streak = streakView(computeStreakStats(dates), today).current;
  const goals = resolveGoals(user?.nutritionGoals ?? null);
  const facts: ProgressFacts = {
    attendance: { visits30, visitsPrev30, streak },
    diet: adherence(meals, goals, today),
    goals: { kcal: goals.kcal, proteinG: goals.proteinG },
    body: {
      weeksTracked: distinctWeeks(measurements.map((m) => m.date)),
      weightChangeKg: weightChange(measurements),
      latestWeightKg: measurements.at(-1)?.weightKg ?? null,
    },
  };
  return { facts, user };
}

export async function getProgress(memberId: string, now: Date, ai: InsightsAi): Promise<Progress> {
  const today = todayIst(now);
  const measurements = await recentMeasurements(memberId, today);
  const [{ facts, user }, badges, todays] = await Promise.all([
    factsFor(memberId, today, measurements),
    badgesFor(memberId),
    ProgressInsight.find({ memberId, date: today }).sort({ createdAt: -1 }).limit(1).lean(),
  ]);
  return {
    today,
    measurements,
    weightChangeKg: facts.body.weightChangeKg,
    attendance: facts.attendance,
    diet: facts.diet,
    badges,
    insights: {
      available: ai.mode !== 'off',
      eligibility: eligibilityOf(user?.dateOfBirth, today),
      consented: user?.progressAiConsent?.version === PROGRESS_AI_CONSENT_VERSION,
      today: todays[0] ? insightDto(todays[0]) : null,
    },
  };
}

/**
 * Adds or replaces the day's measurement. Members write their own; owner and admin write at the
 * desk (`staff`, audited with the member id only). A member cannot overwrite a staff entry.
 */
export async function addMeasurement(
  memberId: string,
  input: AddMeasurement,
  now: Date,
  actor: { id: string; staff: boolean },
): Promise<Measurement> {
  const today = todayIst(now);
  if (!measurementDateAllowed(input.date, today)) {
    throw new HttpError(400, 'Use today or a day in the last 30 days', 'date_invalid');
  }
  if (!measurementInRange(input)) {
    throw new HttpError(400, 'A value is out of range', 'out_of_range');
  }
  if (!actor.staff) {
    const existing = await BodyMeasurement.findOne(
      { memberId, date: input.date },
      { recordedByRole: 1 },
    ).lean();
    if (existing?.recordedByRole === 'staff') {
      throw new HttpError(403, 'This day was recorded at the desk', 'staff_entry');
    }
  }
  const row = await BodyMeasurement.findOneAndUpdate(
    { memberId, date: input.date },
    {
      $set: {
        weightKg: input.weightKg,
        bodyFatPct: input.bodyFatPct ?? null,
        waistCm: input.waistCm ?? null,
        recordedBy: actor.id,
        recordedByRole: actor.staff ? 'staff' : 'member',
      },
    },
    { upsert: true, new: true, runValidators: true },
  ).lean();
  if (actor.staff) {
    await audit({
      actorId: actor.id,
      action: 'measurement.staff_create',
      entity: 'user',
      entityId: memberId,
      after: { memberId },
    });
  }
  return measurementDto(row!);
}

export async function deleteMeasurement(memberId: string, id: string): Promise<void> {
  if (!Types.ObjectId.isValid(id)) throw new HttpError(404, 'Not found', 'not_found');
  const row = await BodyMeasurement.findOne({ _id: id, memberId }, { recordedByRole: 1 }).lean();
  if (!row) throw new HttpError(404, 'Not found', 'not_found');
  if (row.recordedByRole === 'staff') {
    throw new HttpError(403, 'This entry was recorded at the desk', 'staff_entry');
  }
  await BodyMeasurement.deleteOne({ _id: id, memberId });
}

/** For owner and admin on the member's page: the member must exist (404 otherwise). */
export async function memberMeasurements(memberId: string, now: Date): Promise<Measurement[]> {
  await assertMember(memberId);
  return recentMeasurements(memberId, todayIst(now));
}

export async function assertMember(memberId: string) {
  if (!Types.ObjectId.isValid(memberId)) throw new HttpError(404, 'Member not found', 'not_found');
  const u = await User.exists({ _id: memberId, role: 'member' });
  if (!u) throw new HttpError(404, 'Member not found', 'not_found');
}

async function requireEligible(memberId: string, now: Date) {
  const user = await User.findById(memberId, { dateOfBirth: 1, progressAiConsent: 1 }).lean();
  const eligibility = eligibilityOf(user?.dateOfBirth, todayIst(now));
  if (eligibility !== 'ok') {
    throw new HttpError(403, 'Insights are for members 18 and over', 'progress_ai_not_eligible', {
      reason: eligibility,
    });
  }
  return user;
}

export async function giveProgressConsent(memberId: string, now: Date) {
  const user = await requireEligible(memberId, now);
  if (user?.progressAiConsent?.version !== PROGRESS_AI_CONSENT_VERSION) {
    await User.updateOne(
      { _id: memberId },
      { progressAiConsent: { version: PROGRESS_AI_CONSENT_VERSION, at: now } },
    );
    await audit({
      actorId: memberId,
      action: 'progress.ai_consent',
      entity: 'user',
      entityId: memberId,
      after: { consentVersion: PROGRESS_AI_CONSENT_VERSION },
    });
  }
  return { consented: true };
}

/** Stops insights at once and deletes every stored insight set. */
export async function withdrawProgressConsent(memberId: string) {
  const before = await User.findByIdAndUpdate(
    memberId,
    { progressAiConsent: null },
    { projection: { progressAiConsent: 1 } },
  ).lean();
  const { deletedCount } = await ProgressInsight.deleteMany({ memberId });
  if (before?.progressAiConsent) {
    await audit({
      actorId: memberId,
      action: 'progress.ai_consent_withdraw',
      entity: 'user',
      entityId: memberId,
      before: { consentVersion: before.progressAiConsent.version },
      after: { insightsDeleted: deletedCount },
    });
  }
  return { consented: false };
}

export async function todaysInsights(memberId: string, lang: InsightLang, now: Date) {
  const row = await ProgressInsight.findOne({ memberId, date: todayIst(now), lang }).lean();
  return row ? insightDto(row) : null;
}

/**
 * One set per day per language, on the member's request: 18+ (403), consent (409), AI on (503).
 * A second request the same day returns the stored set without calling the model.
 */
export async function generateInsights(
  memberId: string,
  lang: InsightLang,
  now: Date,
  ai: InsightsAi,
): Promise<InsightSet> {
  const user = await requireEligible(memberId, now);
  if (user?.progressAiConsent?.version !== PROGRESS_AI_CONSENT_VERSION) {
    throw new HttpError(409, 'Agree to AI insights first', 'consent_required');
  }
  if (ai.mode === 'off') {
    throw new HttpError(503, 'Insights are switched off', 'progress_ai_unavailable');
  }
  const today = todayIst(now);
  const cached = await todaysInsights(memberId, lang, now);
  if (cached) return cached;

  const measurements = await recentMeasurements(memberId, today);
  const { facts } = await factsFor(memberId, today, measurements);
  let draft;
  try {
    draft = await ai.generate(buildInsightInput(facts, lang));
  } catch (err) {
    if (err instanceof InsightsAiError && err.code === 'unavailable') {
      throw new HttpError(503, 'Insights are not available right now', 'progress_ai_unavailable');
    }
    throw new HttpError(502, 'Could not make insights; try again later', 'progress_ai_failed');
  }
  const clean = sanitizeInsights(draft.raw);
  if (!clean) {
    throw new HttpError(502, 'Could not make insights; try again later', 'progress_ai_failed');
  }
  try {
    await ProgressInsight.create({
      memberId,
      date: today,
      lang,
      ...clean,
      model: ai.model ?? 'unknown',
      usage: draft.usage,
      createdAt: now,
    });
  } catch (err) {
    if (!(err instanceof Error && /E11000/.test(err.message))) throw err; // a parallel request won
  }
  return (await todaysInsights(memberId, lang, now))!;
}
