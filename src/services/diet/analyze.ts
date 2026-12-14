import { randomUUID } from 'node:crypto';
import type { Meal } from '../../contract';
import {
  DIET_CONSENT_VERSION,
  analyzeMealFieldsSchema,
  type AnalyzeMealFields,
} from '../../contract';
import { DIET_AI_CONCURRENCY, DIET_AI_QUEUE_WAIT_MS } from '../../domain/diet/constants';
import { mealDateAllowed, usageDay } from '../../domain/diet/dates';
import { dietAiEligibility } from '../../domain/diet/eligibility';
import { sumItems } from '../../domain/diet/totals';
import { todayIst } from '../../domain/roster-rules/week';
import { HttpError } from '../../lib/http-error';
import { MealLog } from '../../models/meal-log';
import { Media } from '../../models/media';
import { User } from '../../models/user';
import { Limiter } from '../media/limiter';
import { processImage } from '../media/process-image';
import type { MediaStore } from '../media/store';
import { DietAiError, type NutritionAi } from './ai/types';
import { oneMealDto } from './dto';
import { draftExpiry } from './meals';
import { dropMediaById } from './media';
import { recordTokens, refundQuota, reserveQuota } from './usage';

/** Photo processing and the model have separate queues. */
const imageLimiter = new Limiter(2, 20_000);
const aiLimiter = new Limiter(
  DIET_AI_CONCURRENCY,
  DIET_AI_QUEUE_WAIT_MS,
  () => new HttpError(503, 'Photo estimates are busy, try again', 'diet_ai_busy'),
);

export interface AnalyzeDeps {
  ai: NutritionAi;
  store: MediaStore;
  mediaBase: string;
  now: Date;
  logger: {
    info: (o: object, m: string) => void;
    warn: (o: object, m: string) => void;
  };
  /** Aborted when the client goes away. */
  signal: AbortSignal;
}

const isDuplicate = (e: unknown) => (e as { code?: number }).code === 11000;

/**
 * One photo in, one draft meal out. Order: kill switch, age, consent, fields, replay, quota,
 * image pipeline, model, outcome. Only the processed image and the slot word go to the model.
 */
export async function analyzeMeal(
  memberId: string,
  file: Buffer | undefined,
  rawFields: unknown,
  d: AnalyzeDeps,
): Promise<{ meal: Meal; created: boolean }> {
  if (d.ai.mode === 'off') {
    throw new HttpError(503, 'Photo estimates are not available right now', 'diet_ai_unavailable');
  }
  const today = todayIst(d.now);
  const user = await User.findById(memberId, { dateOfBirth: 1, dietAiConsent: 1 }).lean();
  const eligibility = dietAiEligibility({ dateOfBirth: user?.dateOfBirth }, today);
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
    throw new HttpError(409, 'Agree to photo estimates first', 'diet_consent_required');
  }
  const fields: AnalyzeMealFields = analyzeMealFieldsSchema.parse(rawFields);
  if (!mealDateAllowed(fields.date, today)) {
    throw new HttpError(400, 'Meals can only be added for the last 7 days', 'date_not_allowed');
  }
  const existing = await MealLog.findOne({ memberId, clientId: fields.clientId }).lean();
  if (existing) return { meal: await oneMealDto(existing, d.mediaBase), created: false };
  if (!file) throw new HttpError(400, 'Choose a photo to upload', 'missing_file');

  const day = usageDay(d.now);
  await reserveQuota(memberId, day, d.now);
  let mediaId: string | null = null;
  /** True once the unit was either refunded or deliberately kept (the call was answered). */
  let settled = false;
  // Anything that ends without an answer for the member gives the quota unit back.
  const giveUp = async (): Promise<void> => {
    settled = true;
    await Promise.allSettled([
      refundQuota(memberId, day),
      dropMediaById(mediaId, d.store, d.logger),
    ]);
  };

  try {
    const processed = await imageLimiter.run(() =>
      processImage(file, 'meal', d.store, d.now, d.logger),
    );
    const media = await Media.create({
      ownerId: memberId,
      kind: 'meal',
      status: 'pending',
      clientId: randomUUID(),
      width: processed.width,
      height: processed.height,
      blurhash: processed.blurhash,
      variants: processed.variants,
      createdAt: d.now,
    });
    mediaId = media.id;

    const image = await d.store.get(processed.variants.full.key);
    const started = Date.now();
    let outcome;
    try {
      outcome = await aiLimiter.run(() =>
        d.ai.estimate({ image, mimeType: 'image/webp', slot: fields.slot }, d.signal),
      );
    } catch (e) {
      if (e instanceof DietAiError) {
        if (e.usage) await recordTokens(memberId, day, e.usage).catch(() => undefined);
        d.logger.warn(
          {
            verdict: e.code,
            ms: Date.now() - started,
            attempts: e.attempts,
            model: d.ai.model,
            detail: e.detail,
          },
          'diet estimate failed',
        );
        if (e.code === 'blocked') {
          // The call was made and answered: quota stays used, the member sees "not food".
          settled = true;
          await dropMediaById(mediaId, d.store, d.logger);
          throw notFood();
        }
        await giveUp();
        if (e.code === 'unavailable') {
          throw new HttpError(
            503,
            'Photo estimates are not available right now',
            'diet_ai_unavailable',
          );
        }
        if (e.code === 'timeout') {
          throw new HttpError(504, 'The estimate took too long, try again', 'ai_timeout');
        }
        throw new HttpError(502, 'The estimate failed, try again', 'ai_failed');
      }
      throw e;
    }
    await recordTokens(memberId, day, outcome.usage);
    d.logger.info(
      {
        verdict: outcome.kind,
        ms: Date.now() - started,
        attempts: outcome.attempts,
        ...outcome.usage,
        model: d.ai.model,
      },
      'diet estimate',
    );

    settled = true;
    if (outcome.kind !== 'food') {
      await dropMediaById(mediaId, d.store, d.logger);
      throw outcome.kind === 'not_food' ? notFood() : unreadable();
    }
    try {
      const row = await MealLog.create({
        memberId,
        clientId: fields.clientId,
        date: fields.date,
        slot: fields.slot,
        customLabel: fields.slot === 'custom' ? (fields.customLabel ?? null) : null,
        status: 'draft',
        source: 'ai',
        items: outcome.items,
        totals: sumItems(outcome.items),
        photoMediaId: media._id,
        aiModel: d.ai.model,
        aiNote: outcome.note,
        draftExpiresAt: draftExpiry(d.now),
      });
      return { meal: await oneMealDto(row.toObject(), d.mediaBase), created: true };
    } catch (e) {
      if (!isDuplicate(e)) throw e;
      // A retry that raced us won: hand back its meal and drop our copy.
      const winner = await MealLog.findOne({ memberId, clientId: fields.clientId }).lean();
      await giveUp();
      if (!winner) throw e;
      return { meal: await oneMealDto(winner, d.mediaBase), created: false };
    }
  } catch (e) {
    // Rejected photos (type, size), busy queues and crashes never reached an answer: refund them too.
    if (!settled) await giveUp();
    throw e;
  }
}

const notFood = () => new HttpError(422, "We couldn't find food in this photo", 'not_food');
const unreadable = () =>
  new HttpError(422, 'This photo is too dark or blurred to read', 'unreadable');
