import { Router } from 'express';
import {
  createMealSchema,
  dietAiStatusSchema,
  dietConsentSchema,
  dietDayQuerySchema,
  dietDaySchema,
  mealResponseSchema,
  nutritionGoalsSchema,
  updateMealSchema,
  updateNutritionGoalsSchema,
} from '../contract';
import type { AppContext } from '../context';
import { requireAuth, requireRole } from '../middleware/auth';
import { writeLimit } from '../services/feed/write-limit';
import { analyzeMeal } from '../services/diet/analyze';
import { parseUpload } from './media';
import { createMeal, deleteMeal, updateMeal, type MealDeps } from '../services/diet/meals';
import { getGoals, giveConsent, saveGoals, withdrawConsent } from '../services/diet/settings';
import { dietDay } from '../services/diet/summary';
import { afterBadges } from '../services/progress/badges';
import { afterXp } from '../services/xp/refresh';

/**
 * Members' private food diary: day view, meals, goals and the one-time photo consent.
 * Member only. Every lookup is by the signed-in member's id, so another member's meal is a plain 404.
 * Nothing here returns a phone number or any other personal field.
 */
export function dietRouter(ctx: AppContext): Router {
  const router = Router();
  const writes = writeLimit(30);
  const badges = afterBadges(ctx);
  const xp = afterXp(ctx);
  router.use(requireAuth(ctx.env), requireRole('member'));

  const deps = (): MealDeps => ({
    now: ctx.clock(),
    mediaBase: ctx.env.mediaPublicBase,
    store: ctx.store,
    logger: ctx.logger,
  });

  router.get('/day', async (req, res) => {
    const { date } = dietDayQuerySchema.parse(req.query);
    const day = await dietDay(
      req.user!.id,
      date,
      ctx.clock(),
      ctx.nutritionAi,
      ctx.env.mediaPublicBase,
    );
    res.json(dietDaySchema.parse(day));
  });

  router.post('/meals', writes, async (req, res) => {
    const input = createMealSchema.parse(req.body);
    const { meal, created } = await createMeal(req.user!.id, input, deps());
    await badges(req.user!.id);
    await xp(req.user!.id);
    res.status(created ? 201 : 200).json(mealResponseSchema.parse({ meal }));
  });

  router.put('/meals/:id', writes, async (req, res) => {
    const input = updateMealSchema.parse(req.body);
    const meal = await updateMeal(req.user!.id, String(req.params.id), input, deps());
    await badges(req.user!.id);
    await xp(req.user!.id);
    res.json(mealResponseSchema.parse({ meal }));
  });

  router.delete('/meals/:id', writes, async (req, res) => {
    await deleteMeal(req.user!.id, String(req.params.id), deps());
    await badges(req.user!.id);
    await xp(req.user!.id);
    res.status(204).end();
  });

  // Photo estimate: a tighter burst limit than the other diet writes. The multipart text fields
  // (clientId, date, slot, customLabel) arrive in req.body next to the file.
  router.post('/analyze', writeLimit(6), parseUpload, async (req, res) => {
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) abort.abort();
    });
    const { meal, created } = await analyzeMeal(req.user!.id, req.file?.buffer, req.body, {
      ai: ctx.nutritionAi,
      store: ctx.store,
      mediaBase: ctx.env.mediaPublicBase,
      now: ctx.clock(),
      logger: ctx.logger,
      signal: abort.signal,
    });
    res.status(created ? 201 : 200).json(mealResponseSchema.parse({ meal }));
  });

  router.get('/goals', async (req, res) => {
    res.json(nutritionGoalsSchema.parse(await getGoals(req.user!.id)));
  });

  router.put('/goals', writes, async (req, res) => {
    const goals = updateNutritionGoalsSchema.parse(req.body);
    res.json(nutritionGoalsSchema.parse(await saveGoals(req.user!.id, goals, ctx.clock())));
  });

  router.post('/consent', writes, async (req, res) => {
    dietConsentSchema.parse(req.body);
    const status = await giveConsent(req.user!.id, ctx.nutritionAi, ctx.clock());
    res.json(dietAiStatusSchema.parse(status));
  });

  router.delete('/consent', writes, async (req, res) => {
    const status = await withdrawConsent(
      req.user!.id,
      ctx.nutritionAi,
      ctx.clock(),
      ctx.store,
      ctx.logger,
    );
    res.json(dietAiStatusSchema.parse(status));
  });

  return router;
}
