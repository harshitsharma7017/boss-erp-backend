import { Router } from 'express';
import {
  addMeasurementSchema,
  badgesSchema,
  insightsQuerySchema,
  insightsRequestSchema,
  insightSetSchema,
  insightsResponseSchema,
  measurementResponseSchema,
  measurementsResponseSchema,
  progressConsentSchema,
  progressConsentStatusSchema,
  progressSchema,
} from '../contract';
import type { AppContext } from '../context';
import { requireAuth, requireRole } from '../middleware/auth';
import { writeLimit } from '../services/feed/write-limit';
import { afterBadges } from '../services/progress/badges';
import { afterXp } from '../services/xp/refresh';
import {
  addMeasurement,
  assertMember,
  badgesFor,
  deleteMeasurement,
  generateInsights,
  getProgress,
  giveProgressConsent,
  memberMeasurements,
  todaysInsights,
  withdrawProgressConsent,
} from '../services/progress/progress';

/**
 * The member's own progress (task 6): measurements, the progress view, badges and AI insights.
 * Member only, by the signed-in member's id (no member id in any path). Mounted at /members/me,
 * before /members; each route carries its own guard so other /members/me paths fall through.
 */
export function progressRouter(ctx: AppContext): Router {
  const router = Router();
  const member = [requireAuth(ctx.env), requireRole('member')];
  const writes = writeLimit(30);
  // The model runs at most once per day per language; repeats are served from the stored set.
  const aiWrites = writeLimit(30);
  const badges = afterBadges(ctx);
  const xp = afterXp(ctx);

  router.get('/progress', ...member, async (req, res) => {
    res.json(progressSchema.parse(await getProgress(req.user!.id, ctx.clock(), ctx.insightsAi)));
  });

  router.post('/measurements', ...member, writes, async (req, res) => {
    const input = addMeasurementSchema.parse(req.body);
    const measurement = await addMeasurement(req.user!.id, input, ctx.clock(), {
      id: req.user!.id,
      staff: false,
    });
    await badges(req.user!.id);
    await xp(req.user!.id);
    res.status(201).json(measurementResponseSchema.parse({ measurement }));
  });

  router.delete('/measurements/:id', ...member, writes, async (req, res) => {
    await deleteMeasurement(req.user!.id, String(req.params.id));
    await xp(req.user!.id);
    res.status(204).end();
  });

  router.get('/badges', ...member, async (req, res) => {
    res.json(badgesSchema.parse(await badgesFor(req.user!.id)));
  });

  router.post('/progress/consent', ...member, writes, async (req, res) => {
    progressConsentSchema.parse(req.body);
    const status = await giveProgressConsent(req.user!.id, ctx.clock());
    res.json(progressConsentStatusSchema.parse(status));
  });

  router.delete('/progress/consent', ...member, writes, async (req, res) => {
    res.json(progressConsentStatusSchema.parse(await withdrawProgressConsent(req.user!.id)));
  });

  router.get('/progress/insights', ...member, async (req, res) => {
    const { lang } = insightsQuerySchema.parse(req.query);
    const insights = await todaysInsights(req.user!.id, lang, ctx.clock());
    res.json(insightsResponseSchema.parse({ insights }));
  });

  router.post('/progress/insights', ...member, aiWrites, async (req, res) => {
    const { lang } = insightsRequestSchema.parse(req.body);
    const set = await generateInsights(req.user!.id, lang, ctx.clock(), ctx.insightsAi);
    res.json(insightSetSchema.parse(set));
  });

  return router;
}

/** Owner and admin enter and read a member's measurements at the desk. Trainers get 403. */
export function adminMeasurementsRouter(ctx: AppContext): Router {
  const router = Router();
  const staff = [requireAuth(ctx.env), requireRole('owner', 'admin')];
  const badges = afterBadges(ctx);
  const xp = afterXp(ctx);

  router.get('/members/:id/measurements', ...staff, async (req, res) => {
    const measurements = await memberMeasurements(String(req.params.id), ctx.clock());
    res.json(measurementsResponseSchema.parse({ measurements }));
  });

  router.post('/members/:id/measurements', ...staff, writeLimit(60), async (req, res) => {
    const memberId = String(req.params.id);
    await assertMember(memberId);
    const input = addMeasurementSchema.parse(req.body);
    const measurement = await addMeasurement(memberId, input, ctx.clock(), {
      id: req.user!.id,
      staff: true,
    });
    await badges(memberId);
    await xp(memberId);
    res.status(201).json(measurementResponseSchema.parse({ measurement }));
  });

  return router;
}
