import { Schema, model } from 'mongoose';
import { SHIFT_COLORS } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

const segmentSchema = new Schema({ start: String, end: String }, { _id: false });

const shiftTypeSchema = new Schema(
  {
    // Built-in codes (MORNING...) or a generated X_ code for owner-made types.
    code: { type: String, required: true }, // unique per gym (index below)
    name: { type: String, required: true, trim: true },
    segments: { type: [segmentSchema], default: [] },
    color: { type: String, enum: SHIFT_COLORS, default: null },
    // false = archived: hidden from pickers and lists, kept for names on old roster entries.
    active: { type: Boolean, default: true, required: true },
  },
  { collection: 'shiftTypes', timestamps: true },
);

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
shiftTypeSchema.plugin(gymScoped);
shiftTypeSchema.index({ gymId: 1, code: 1 }, { unique: true });

export const ShiftType = model('ShiftType', shiftTypeSchema);
