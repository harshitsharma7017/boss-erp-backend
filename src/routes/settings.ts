import { Router } from 'express';
import mongoose from 'mongoose';
import { settingsResponseSchema, updateRosterSettingsRequestSchema } from '../contract';
import type { Env } from '../config/env';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { CoverRule } from '../models/cover-rule';
import { Settings } from '../models/settings';
import { gymMatch } from '../models/plugins/gym-scoped';

export async function loadSettings(session?: mongoose.ClientSession) {
  const settings = await Settings.findOne({ key: 'default' }).session(session ?? null);
  if (!settings) throw new HttpError(500, 'Settings are not initialised', 'internal');
  const coverRules = await CoverRule.find({}).session(session ?? null);
  return settingsResponseSchema.parse({
    settings: {
      blocks: {
        MORNING: { start: settings.blocks!.MORNING!.start, end: settings.blocks!.MORNING!.end },
        EVENING: { start: settings.blocks!.EVENING!.start, end: settings.blocks!.EVENING!.end },
      },
      graceMinutes: settings.graceMinutes,
      weekStartsOn: settings.weekStartsOn,
      timezone: settings.timezone,
    },
    coverRules: coverRules.map((r) => ({
      block: r.block,
      dayType: r.dayType,
      requiredCount: r.requiredCount,
    })),
  });
}

export function settingsRouter(env: Env): Router {
  const router = Router();
  router.use(requireAuth(env));

  router.get('/', requireRole('owner', 'admin'), async (_req, res) => {
    res.json(await loadSettings());
  });

  router.put('/', requireRole('owner'), async (req, res) => {
    const input = updateRosterSettingsRequestSchema.parse(req.body);
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const doc = await Settings.findOne({ key: 'default' }).session(session);
        if (!doc) throw new HttpError(500, 'Settings are not initialised', 'internal');
        const before = await loadSettings(session);
        doc.set('blocks', input.blocks);
        doc.graceMinutes = input.graceMinutes;
        doc.updatedBy = req.user!.id as never;
        await doc.save({ session });
        const gym = gymMatch(); // bulkWrite skips the gym plugin
        await CoverRule.bulkWrite(
          input.coverRules.map((r) => ({
            updateOne: {
              filter: { ...gym, block: r.block, dayType: r.dayType },
              update: { $set: { requiredCount: r.requiredCount } },
              upsert: true,
            },
          })),
          { session },
        );
        await audit(
          {
            actorId: req.user!.id,
            action: 'settings.update',
            entity: 'settings',
            entityId: doc.id,
            before,
            after: await loadSettings(session),
          },
          { session },
        );
      });
      res.json(await loadSettings());
    } finally {
      await session.endSession();
    }
  });

  return router;
}
