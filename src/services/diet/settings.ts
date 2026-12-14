import {
  DIET_AI_DAILY_LIMIT,
  DIET_CONSENT_VERSION,
  type DietAiStatus,
  type NutritionGoals,
  type UpdateNutritionGoals,
} from '../../contract';
import { usageDay } from '../../domain/diet/dates';
import { dietAiEligibility } from '../../domain/diet/eligibility';
import { resolveGoals } from '../../domain/diet/goals';
import { todayIst } from '../../domain/roster-rules/week';
import { HttpError } from '../../lib/http-error';
import { audit } from '../../lib/audit';
import { DietAiUsage } from '../../models/diet-ai-usage';
import { MealLog } from '../../models/meal-log';
import { Media } from '../../models/media';
import { User } from '../../models/user';
import type { MediaStore } from '../media/store';
import type { NutritionAi } from './ai/types';
import { dropMediaFiles } from './media';

const MODE = { gemini: 'on', stub: 'stub', off: 'off' } as const;

/** What the Diet page needs to decide whether to offer the camera. */
export async function aiStatus(
  memberId: string,
  ai: NutritionAi,
  now: Date,
): Promise<DietAiStatus> {
  const [user, usage] = await Promise.all([
    User.findById(memberId, { dateOfBirth: 1, dietAiConsent: 1 }).lean(),
    DietAiUsage.findOne({ memberId, date: usageDay(now) }, { count: 1 }).lean(),
  ]);
  const eligibility = dietAiEligibility({ dateOfBirth: user?.dateOfBirth }, todayIst(now));
  return {
    mode: MODE[ai.mode],
    eligible: eligibility.ok,
    reason: eligibility.ok ? null : eligibility.reason,
    consented: user?.dietAiConsent?.version === DIET_CONSENT_VERSION,
    consentVersion: DIET_CONSENT_VERSION,
    dailyLimit: DIET_AI_DAILY_LIMIT,
    usedToday: usage?.count ?? 0,
  };
}

export async function getGoals(memberId: string): Promise<NutritionGoals> {
  const u = await User.findById(memberId, { nutritionGoals: 1 }).lean();
  return resolveGoals(u?.nutritionGoals ?? null);
}

export async function saveGoals(
  memberId: string,
  goals: UpdateNutritionGoals,
  now: Date,
): Promise<NutritionGoals> {
  await User.updateOne({ _id: memberId }, { nutritionGoals: { ...goals, updatedAt: now } });
  return getGoals(memberId);
}

export async function giveConsent(memberId: string, ai: NutritionAi, now: Date) {
  const user = await User.findById(memberId, { dateOfBirth: 1, dietAiConsent: 1 }).lean();
  const eligibility = dietAiEligibility({ dateOfBirth: user?.dateOfBirth }, todayIst(now));
  if (!eligibility.ok) {
    throw new HttpError(
      403,
      'Photo estimates are for members 18 and over',
      'diet_ai_not_eligible',
      {
        reason: eligibility.reason,
      },
    );
  }
  if (user?.dietAiConsent?.version !== DIET_CONSENT_VERSION) {
    await User.updateOne(
      { _id: memberId },
      { dietAiConsent: { version: DIET_CONSENT_VERSION, at: now } },
    );
    await audit({
      actorId: memberId,
      action: 'diet.ai_consent',
      entity: 'user',
      entityId: memberId,
      after: { consentVersion: DIET_CONSENT_VERSION },
    });
  }
  return aiStatus(memberId, ai, now);
}

/** Stops photo estimates at once and deletes every stored meal photo and unsaved draft. Saved entries stay. */
export async function withdrawConsent(
  memberId: string,
  ai: NutritionAi,
  now: Date,
  store: MediaStore,
  logger: { warn: (o: object, m: string) => void },
) {
  const before = await User.findByIdAndUpdate(
    memberId,
    { dietAiConsent: null },
    { projection: { dietAiConsent: 1 } },
  ).lean();
  const photos = await Media.find({
    ownerId: memberId,
    kind: 'meal',
    status: { $ne: 'deleted' },
  }).lean();
  await MealLog.deleteMany({ memberId, status: 'draft' });
  await MealLog.updateMany({ memberId, photoMediaId: { $ne: null } }, { photoMediaId: null });
  await dropMediaFiles(photos, store, logger);
  if (before?.dietAiConsent) {
    await audit({
      actorId: memberId,
      action: 'diet.ai_consent_withdraw',
      entity: 'user',
      entityId: memberId,
      before: { consentVersion: before.dietAiConsent.version },
      after: { photosDeleted: photos.length },
    });
  }
  return aiStatus(memberId, ai, now);
}
