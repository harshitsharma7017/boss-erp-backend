import { Schema, model } from 'mongoose';
import { SHIFT_COLORS } from '../contract';

const segmentSchema = new Schema({ start: String, end: String }, { _id: false });

const shiftTypeSchema = new Schema(
  {
    // Built-in codes (MORNING...) or a generated X_ code for owner-made types.
    code: { type: String, required: true, unique: true },
    name: { type: String, required: true, trim: true },
    segments: { type: [segmentSchema], default: [] },
    color: { type: String, enum: SHIFT_COLORS, default: null },
    // false = archived: hidden from pickers and lists, kept for names on old roster entries.
    active: { type: Boolean, default: true, required: true },
  },
  { collection: 'shiftTypes', timestamps: true },
);

export const ShiftType = model('ShiftType', shiftTypeSchema);
