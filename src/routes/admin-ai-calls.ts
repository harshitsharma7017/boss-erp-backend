import { Router } from 'express';
import {
  callSettingsSchema,
  callStatusSchema,
  callsPageSchema,
  callsQuerySchema,
  callTranscriptSchema,
  updateCallSettingsSchema,
} from '../contract';
import type { AppContext } from '../context';
import { requireAuth, requireRole } from '../middleware/auth';
import { callStatus, pageCalls, transcriptOf, updateCallSettings } from '../services/calls/calls';
import { loadCallSettings } from '../services/calls/settings';
import { writeLimit } from '../services/feed/write-limit';

/**
 * The AI receptionist's call log and settings. Owner and admin read; only the owner changes the
 * settings. Callers appear as the last four digits only, and nothing here returns a full number.
 * Mounted at /admin. `status` and `settings` come before `:id`.
 */
export function adminAiCallsRouter(ctx: AppContext): Router {
  const router = Router();
  const staff = [requireAuth(ctx.env), requireRole('owner', 'admin'), writeLimit(60)];
  const owner = [requireAuth(ctx.env), requireRole('owner'), writeLimit(60)];

  router.get('/ai-calls', ...staff, async (req, res) => {
    const q = callsQuerySchema.parse(req.query);
    res.json(callsPageSchema.parse(await pageCalls(q.view, q.cursor)));
  });

  router.get('/ai-calls/status', ...staff, async (_req, res) => {
    res.json(callStatusSchema.parse(await callStatus(ctx.env)));
  });

  router.get('/ai-calls/settings', ...staff, async (_req, res) => {
    res.json(callSettingsSchema.parse(await loadCallSettings()));
  });

  router.patch('/ai-calls/settings', ...owner, async (req, res) => {
    const patch = updateCallSettingsSchema.parse(req.body);
    res.json(callSettingsSchema.parse(await updateCallSettings(req.user!.id, patch)));
  });

  router.get('/ai-calls/:id/transcript', ...staff, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(callTranscriptSchema.parse(await transcriptOf(String(req.params.id))));
  });

  return router;
}
