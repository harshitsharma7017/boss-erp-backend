import { Schema, model } from 'mongoose';
import { DEVICE_PLATFORMS } from '../contract';

/** A native app's push token. One row per token; a phone that signs in as someone else moves to them. */
const deviceTokenSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    platform: { type: String, enum: DEVICE_PLATFORMS, required: true },
    token: { type: String, required: true },
    lastSuccessAt: { type: Date, default: null },
  },
  { collection: 'deviceTokens', timestamps: true },
);
deviceTokenSchema.index({ token: 1 }, { unique: true });
deviceTokenSchema.index({ userId: 1 });

export const DeviceToken = model('DeviceToken', deviceTokenSchema);
