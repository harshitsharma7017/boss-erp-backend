import { Schema, model } from 'mongoose';
import { COVER_BLOCKS, DAY_TYPES } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

const coverRuleSchema = new Schema(
  {
    block: { type: String, enum: COVER_BLOCKS, required: true },
    dayType: { type: String, enum: DAY_TYPES, required: true },
    requiredCount: { type: Number, required: true, min: 0 },
  },
  { collection: 'coverRules' },
);
coverRuleSchema.index({ gymId: 1, block: 1, dayType: 1 }, { unique: true });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
coverRuleSchema.plugin(gymScoped);

export const CoverRule = model('CoverRule', coverRuleSchema);
