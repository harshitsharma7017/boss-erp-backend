import { Schema, model } from 'mongoose';
import { INSIGHT_AREAS, INSIGHT_LANGS } from '../contract';

/** Days an insight set is kept; the member's request makes at most one per day per language. */
export const PROGRESS_INSIGHT_TTL_DAYS = 30;

/** AI insights for one member, day and language. Shown to the member only; deleted on consent withdrawal. */
const progressInsightSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true },
    lang: { type: String, enum: INSIGHT_LANGS, required: true },
    items: {
      type: [
        new Schema(
          { area: { type: String, enum: INSIGHT_AREAS, required: true }, text: String },
          { _id: false },
        ),
      ],
      default: [],
    },
    nextStep: { type: String, required: true },
    model: { type: String, required: true },
    usage: {
      type: new Schema({ in: Number, out: Number }, { _id: false }),
      default: () => ({ in: 0, out: 0 }),
    },
    createdAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'progress_insights', versionKey: false },
);
progressInsightSchema.index({ memberId: 1, date: 1, lang: 1 }, { unique: true });
progressInsightSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: PROGRESS_INSIGHT_TTL_DAYS * 86_400 },
);

export const ProgressInsight = model('ProgressInsight', progressInsightSchema);
