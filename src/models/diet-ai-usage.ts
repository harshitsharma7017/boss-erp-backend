import { Schema, model } from 'mongoose';
import { DIET_USAGE_RETENTION_DAYS } from '../domain/diet/constants';

/**
 * Photo analyses used per member per IST day (the daily quota) and the token totals for cost tracking.
 * A separate counter, so deleting a meal never refunds the quota. The unique (memberId, date) index
 * is what makes the quota atomic: an upsert at the limit raises a duplicate-key error.
 */
const dietAiUsageSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true },
    count: { type: Number, default: 0, required: true },
    inputTokens: { type: Number, default: 0, required: true },
    outputTokens: { type: Number, default: 0, required: true },
    thoughtTokens: { type: Number, default: 0, required: true },
    createdAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'diet_ai_usage', versionKey: false },
);
dietAiUsageSchema.index({ memberId: 1, date: 1 }, { unique: true });
dietAiUsageSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: DIET_USAGE_RETENTION_DAYS * 86_400 },
);

export const DietAiUsage = model('DietAiUsage', dietAiUsageSchema);
