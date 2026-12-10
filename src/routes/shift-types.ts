import { Router } from 'express';
import mongoose from 'mongoose';
import {
  SHIFT_CODES,
  SHIFT_SEGMENT_COUNTS,
  shiftCodeSchema,
  shiftTypeSchema,
  updateShiftTypeRequestSchema,
  type ShiftCode,
} from '../contract';
import type { Env } from '../config/env';
import { todayIst } from '../domain/roster-rules';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { RosterEntry } from '../models/roster-entry';
import { ShiftType } from '../models/shift-type';

type ShiftTypeDoc = InstanceType<typeof ShiftType>;

const toDto = (t: ShiftTypeDoc) =>
  shiftTypeSchema.parse({
    id: t.id,
    code: t.code,
    name: t.name,
    segments: t.segments.map((s) => ({ start: s.start, end: s.end })),
    active: t.active,
  });

export function shiftTypesRouter(env: Env): Router {
  const router = Router();
  router.use(requireAuth(env));

  router.get('/', requireRole('owner', 'admin'), async (_req, res) => {
    const types = await ShiftType.find({});
    const order = (c: ShiftCode) => SHIFT_CODES.indexOf(c);
    types.sort((a, b) => order(a.code) - order(b.code));
    res.json({ shiftTypes: types.map(toDto) });
  });

  router.put('/:code', requireRole('owner'), async (req, res) => {
    const code = shiftCodeSchema.safeParse(req.params.code);
    if (!code.success) throw new HttpError(404, 'Shift type not found', 'shift_type_not_found');
    const input = updateShiftTypeRequestSchema.parse(req.body);
    if (input.segments.length !== SHIFT_SEGMENT_COUNTS[code.data]) {
      throw new HttpError(
        400,
        `${code.data} needs exactly ${SHIFT_SEGMENT_COUNTS[code.data]} segment(s)`,
        'validation_error',
      );
    }
    if (input.applyFrom && input.applyFrom <= todayIst()) {
      throw new HttpError(400, 'applyFrom must be after today', 'apply_from_not_future');
    }

    const session = await mongoose.startSession();
    try {
      let result!: { shiftType: ShiftTypeDoc; updatedEntries: number };
      await session.withTransaction(async () => {
        const type = await ShiftType.findOne({ code: code.data }).session(session);
        if (!type) throw new HttpError(404, 'Shift type not found', 'shift_type_not_found');
        const before = toDto(type);
        if (input.name) type.name = input.name;
        type.set('segments', input.segments);
        await type.save({ session });
        let updatedEntries = 0;
        if (input.applyFrom) {
          // CUSTOM entries have shiftTypeId null, so they are never matched.
          const r = await RosterEntry.updateMany(
            { shiftTypeId: type._id, date: { $gte: input.applyFrom } },
            { $set: { segments: input.segments, updatedBy: req.user!.id } },
            { session },
          );
          updatedEntries = r.modifiedCount;
        }
        await audit(
          {
            actorId: req.user!.id,
            action: 'shift_type.update',
            entity: 'shiftType',
            entityId: type.id,
            before,
            after: { ...toDto(type), applyFrom: input.applyFrom ?? null, updatedEntries },
          },
          { session },
        );
        result = { shiftType: type, updatedEntries };
      });
      res.json({ shiftType: toDto(result.shiftType), updatedEntries: result.updatedEntries });
    } finally {
      await session.endSession();
    }
  });

  return router;
}
