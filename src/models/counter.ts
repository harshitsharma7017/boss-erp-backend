import { Schema, model } from 'mongoose';

/** Receipt counters, one document per financial year: `receipt:2026-27`. */
const counterSchema = new Schema(
  { _id: { type: String, required: true }, seq: { type: Number, required: true, default: 0 } },
  { collection: 'counters', versionKey: false },
);

export const Counter = model('Counter', counterSchema);
