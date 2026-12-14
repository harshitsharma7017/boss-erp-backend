import { Schema, model, type InferSchemaType } from 'mongoose';
import {
  ESTIMATE_CONFIDENCE,
  MEAL_CUSTOM_LABEL_MAX,
  MEAL_SLOTS,
  MEAL_SOURCES,
  MEAL_STATUSES,
} from '../contract';
import { MEAL_LOG_RETENTION_DAYS } from '../domain/diet/constants';

const item = new Schema(
  {
    name: { type: String, required: true },
    portion: { type: String, default: '' },
    grams: { type: Number, default: null },
    kcal: { type: Number, required: true },
    proteinG: { type: Number, required: true },
    carbsG: { type: Number, required: true },
    fatG: { type: Number, required: true },
    confidence: { type: String, enum: [...ESTIMATE_CONFIDENCE, null], default: null },
    fromLabel: { type: Boolean, default: false },
  },
  { _id: false },
);

/**
 * One meal in a member's diary. An AI estimate is a `draft` until the member saves it; drafts are
 * excluded from every total and expire by TTL. Totals are recomputed on the server on every write.
 */
const mealLogSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientId: { type: String, required: true },
    /** IST calendar day, YYYY-MM-DD. */
    date: { type: String, required: true },
    slot: { type: String, enum: MEAL_SLOTS, required: true },
    customLabel: { type: String, maxlength: MEAL_CUSTOM_LABEL_MAX, default: null },
    status: { type: String, enum: MEAL_STATUSES, required: true },
    source: { type: String, enum: MEAL_SOURCES, required: true },
    items: { type: [item], default: [] },
    totals: {
      kcal: { type: Number, required: true },
      proteinG: { type: Number, required: true },
      carbsG: { type: Number, required: true },
      fatG: { type: Number, required: true },
    },
    photoMediaId: { type: Schema.Types.ObjectId, ref: 'Media', default: null },
    /** Stored for cost and drift tracking; never returned to the member. */
    aiModel: { type: String, default: null },
    aiNote: { type: String, maxlength: 200, default: null },
    /** Set only on drafts. The TTL index below ignores null, so saved meals never expire here. */
    draftExpiresAt: { type: Date, default: null },
  },
  { collection: 'meal_logs', timestamps: true },
);
mealLogSchema.index({ memberId: 1, date: 1, status: 1 });
mealLogSchema.index({ memberId: 1, clientId: 1 }, { unique: true });
mealLogSchema.index({ draftExpiresAt: 1 }, { expireAfterSeconds: 0 });
mealLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: MEAL_LOG_RETENTION_DAYS * 86_400 });

export const MealLog = model('MealLog', mealLogSchema);
export type MealLogDoc = InferSchemaType<typeof mealLogSchema> & { id: string };
