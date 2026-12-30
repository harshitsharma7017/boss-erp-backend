import { Schema, model } from 'mongoose';
import { NOTIFICATION_EVENT_TYPES } from '../contract';

export const PUSH_STATUSES = ['pending', 'sent', 'skipped', 'failed'] as const;
export const WHATSAPP_STATUSES = [
  'pending',
  'sending',
  'sent',
  'delivered',
  'read',
  'failed',
  'skipped',
] as const;
export type WhatsAppStatus = (typeof WHATSAPP_STATUSES)[number];

const notificationSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: NOTIFICATION_EVENT_TYPES, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    push: {
      status: { type: String, enum: PUSH_STATUSES, default: 'pending', required: true },
      attempts: { type: Number, default: 0, required: true },
      lastError: { type: String, default: null },
    },
    /** WhatsApp delivery state (docs/whatsapp-plan.md); null = no message. Never returned by an API. */
    whatsapp: {
      type: new Schema(
        {
          status: { type: String, enum: WHATSAPP_STATUSES, required: true },
          attempts: { type: Number, default: 0, required: true },
          lastError: { type: String, default: null },
          messageId: { type: String },
          at: { type: Date, required: true },
        },
        { _id: false },
      ),
      default: null,
    },
    sentAt: { type: Date, default: null },
    readAt: { type: Date, default: null },
    createdAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'notifications', versionKey: false },
);
notificationSchema.index({ userId: 1, createdAt: -1 });
notificationSchema.index({ userId: 1, readAt: 1 });
notificationSchema.index({ 'whatsapp.messageId': 1 }, { sparse: true }); // delivery webhook

export const Notification = model('Notification', notificationSchema);
