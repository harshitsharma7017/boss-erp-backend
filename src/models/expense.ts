import { Schema, Types, model, type InferSchemaType } from 'mongoose';
import {
  CAMPAIGN_MAX,
  EXPENSE_CATEGORIES,
  MARKETING_CHANNELS,
  MONEY_MAX_PAISE,
  NOTE_MAX,
} from '../contract';
import { requiredDate } from './finance-fields';
import { gymScoped } from './plugins/gym-scoped';

/**
 * Something the gym spent money on (owner only). Never deleted: voided with a reason. `channel` and
 * `campaign` are set for marketing only; `campaignKey` is the lower-cased campaign, so cost per
 * lead (phase D) can match it to a lead's campaign.
 */
const expenseSchema = new Schema(
  {
    date: requiredDate,
    category: { type: String, enum: EXPENSE_CATEGORIES, required: true },
    amountPaise: { type: Number, required: true, min: 1, max: MONEY_MAX_PAISE },
    // Free text: never audited or logged.
    note: { type: String, default: '', maxlength: NOTE_MAX },
    channel: { type: String, enum: MARKETING_CHANNELS, default: null },
    campaign: { type: String, default: null, maxlength: CAMPAIGN_MAX },
    campaignKey: { type: String, default: null, maxlength: CAMPAIGN_MAX },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientId: { type: String, required: true },
    voidedAt: { type: Date, default: null },
    voidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    voidReason: { type: String, default: null, maxlength: NOTE_MAX },
  },
  { collection: 'expenses', versionKey: false, timestamps: true },
);
expenseSchema.index({ recordedBy: 1, clientId: 1 }, { unique: true }); // idempotent create
expenseSchema.index({ date: 1 });
expenseSchema.index({ category: 1, date: 1 });
expenseSchema.index({ channel: 1, campaignKey: 1, date: 1 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
expenseSchema.plugin(gymScoped);

export const Expense = model('Expense', expenseSchema);
export type ExpenseDoc = InferSchemaType<typeof expenseSchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};
