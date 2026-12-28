import { Schema, model } from 'mongoose';
import { MEAL_SLOTS, XP_SOURCES } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

/**
 * The XP ledger: one row per award, (memberId, source, ref) unique so a rebuild never doubles it.
 * Rows from the last 35 days are rebuilt from their sources; older rows are frozen. A member sees
 * only their own events; staff never see XP.
 */
const xpEventSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    source: { type: String, enum: XP_SOURCES, required: true },
    /** What earned it: a date, a meal id, an ISO week or a badge id. */
    ref: { type: String, required: true },
    /** IST date YYYY-MM-DD. */
    date: { type: String, required: true },
    xp: { type: Number, required: true },
    mealSlot: { type: String, enum: [...MEAL_SLOTS, null], default: null },
    badgeId: { type: String, default: null },
    rulesVersion: { type: Number, required: true },
    createdAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'xp_events', versionKey: false },
);
xpEventSchema.index({ gymId: 1, memberId: 1, source: 1, ref: 1 }, { unique: true });
xpEventSchema.index({ date: 1, memberId: 1 }); // the month board
xpEventSchema.index({ memberId: 1, date: -1, _id: -1 }); // recent events and the window rebuild

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
xpEventSchema.plugin(gymScoped);

export const XpEvent = model('XpEvent', xpEventSchema);
