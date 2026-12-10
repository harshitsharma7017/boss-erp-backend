import { Schema, model } from 'mongoose';
import { SHIFT_CODES } from '../contract';

const segmentSchema = new Schema({ start: String, end: String }, { _id: false });

const shiftTypeSchema = new Schema(
  {
    code: { type: String, enum: SHIFT_CODES, required: true, unique: true },
    name: { type: String, required: true, trim: true },
    segments: { type: [segmentSchema], default: [] },
    active: { type: Boolean, default: true, required: true },
  },
  { collection: 'shiftTypes', timestamps: true },
);

export const ShiftType = model('ShiftType', shiftTypeSchema);
