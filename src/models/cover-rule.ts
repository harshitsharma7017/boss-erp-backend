import { Schema, model } from 'mongoose';
import { COVER_BLOCKS, DAY_TYPES } from '../contract';

const coverRuleSchema = new Schema(
  {
    block: { type: String, enum: COVER_BLOCKS, required: true },
    dayType: { type: String, enum: DAY_TYPES, required: true },
    requiredCount: { type: Number, required: true, min: 0 },
  },
  { collection: 'coverRules' },
);
coverRuleSchema.index({ block: 1, dayType: 1 }, { unique: true });

export const CoverRule = model('CoverRule', coverRuleSchema);
