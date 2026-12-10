import { Schema, model } from 'mongoose';
import { NOTIFICATION_EVENT_TYPES } from '../contract';

export const PUSH_STATUSES = ['pending', 'sent', 'skipped', 'failed'] as const;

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
    sentAt: { type: Date, default: null },
    readAt: { type: Date, default: null },
    createdAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'notifications', versionKey: false },
);
notificationSchema.index({ userId: 1, createdAt: -1 });
notificationSchema.index({ userId: 1, readAt: 1 });

export const Notification = model('Notification', notificationSchema);
