import { Schema, model } from 'mongoose';
import { PLAN_FOODS, PLAN_GOALS, PLAN_LEVELS, PLAN_MODES } from '../contract';

/**
 * A member's template plan: the five answers only. The workout and the diet day are looked up from
 * the templates on every read, so a changed template reaches everyone without a resubmit.
 * `templatesVersion` is the version the answers were saved under (information only).
 */
const memberPlanSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    input: {
      type: new Schema(
        {
          goal: { type: String, enum: PLAN_GOALS, required: true },
          days: { type: Number, enum: [3, 4, 5], required: true },
          level: { type: String, enum: PLAN_LEVELS, required: true },
          mode: { type: String, enum: PLAN_MODES, required: true },
          food: { type: String, enum: PLAN_FOODS, required: true },
        },
        { _id: false },
      ),
      required: true,
    },
    templatesVersion: { type: Number, required: true },
    createdAt: { type: Date, default: Date.now, required: true },
    updatedAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'member_plans', versionKey: false },
);
memberPlanSchema.index({ memberId: 1 }, { unique: true });

export const MemberPlanModel = model('MemberPlan', memberPlanSchema);
