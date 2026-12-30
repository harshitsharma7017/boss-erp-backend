import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { REMINDER_MESSAGE_STATES, RENEWAL_STAGES } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

export const REMINDER_STATUSES = ['claimed', 'sent', 'skipped'] as const;

/**
 * One row per (membership, stage): the claim that makes a reminder at-most-once. The sweep inserts
 * the row before it notifies, so a concurrent or repeated sweep finds the duplicate key and sends
 * nothing. A row starts `claimed`, and becomes `sent` once the notification exists; a crash in
 * between leaves it `claimed` (at most once, never shown as sent). `skipped` rows record a stage that
 * was never sent (a late sweep, or a suspended member). `message` says whether a WhatsApp message went
 * with the app reminder: it is null on skipped rows, `not_configured` when none was attempted, and
 * `queued` until the job or the delivery webhook makes it `sent` (Meta accepted it) or `failed`.
 */
const renewalReminderSchema = new Schema(
  {
    membershipId: { type: Schema.Types.ObjectId, ref: 'Membership', required: true },
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    stage: { type: String, enum: RENEWAL_STAGES, required: true },
    status: { type: String, enum: REMINDER_STATUSES, required: true },
    notificationId: { type: Schema.Types.ObjectId, ref: 'Notification', default: null },
    message: { type: String, enum: REMINDER_MESSAGE_STATES, default: null },
    at: { type: Date, required: true },
  },
  { collection: 'renewal_reminders', versionKey: false },
);
renewalReminderSchema.index({ membershipId: 1, stage: 1 }, { unique: true }); // the claim
renewalReminderSchema.index({ memberId: 1, at: -1 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
renewalReminderSchema.plugin(gymScoped);

export const RenewalReminder = model('RenewalReminder', renewalReminderSchema);
export type RenewalReminderRow = InferSchemaType<typeof renewalReminderSchema> & {
  _id: Types.ObjectId;
};
