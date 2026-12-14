import { DIET_AI_DAILY_LIMIT } from '../../contract';
import { quotaResetsAt } from '../../domain/diet/dates';
import { HttpError } from '../../lib/http-error';
import { DietAiUsage } from '../../models/diet-ai-usage';
import type { TokenUsage } from './ai/types';

const isDuplicate = (e: unknown) => (e as { code?: number }).code === 11000;

/**
 * Reserves one analysis for this member and IST day before the model is called. The unique
 * (memberId, date) index makes it atomic: an upsert at the limit raises a duplicate-key error.
 * Two first-of-the-day requests can race on the insert, so a duplicate gets one more try.
 */
export async function reserveQuota(memberId: string, date: string, now: Date): Promise<void> {
  const reserve = () =>
    DietAiUsage.findOneAndUpdate(
      { memberId, date, count: { $lt: DIET_AI_DAILY_LIMIT } },
      { $inc: { count: 1 }, $setOnInsert: { createdAt: now } },
      { upsert: true },
    );
  try {
    await reserve();
  } catch (e) {
    if (!isDuplicate(e)) throw e;
    try {
      await reserve();
    } catch (e2) {
      if (!isDuplicate(e2)) throw e2;
      throw new HttpError(
        429,
        `You have used today's ${DIET_AI_DAILY_LIMIT} photo estimates`,
        'diet_ai_daily_limit',
        { limit: DIET_AI_DAILY_LIMIT, resetsAt: quotaResetsAt(now).toISOString() },
      );
    }
  }
}

/** Gives the unit back when the member got no answer. */
export async function refundQuota(memberId: string, date: string): Promise<void> {
  await DietAiUsage.updateOne({ memberId, date, count: { $gt: 0 } }, { $inc: { count: -1 } });
}

/** Token totals for cost tracking. Kept on the same document as the count. */
export async function recordTokens(memberId: string, date: string, u: TokenUsage): Promise<void> {
  await DietAiUsage.updateOne(
    { memberId, date },
    {
      $inc: {
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        thoughtTokens: u.thoughtTokens,
      },
    },
  );
}
