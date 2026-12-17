import { Schema, model } from 'mongoose';
import { TRAINER_CLIENT_LIMIT_DEFAULT, TRAINER_CLIENT_LIMIT_MAX } from '../contract';

/** Business settings singleton (key `default`). The roster settings live in their own collection. */
const businessSettingsSchema = new Schema(
  {
    key: { type: String, required: true, default: 'default' },
    trainerClientLimit: {
      type: Number,
      required: true,
      default: TRAINER_CLIENT_LIMIT_DEFAULT,
      min: 1,
      max: TRAINER_CLIENT_LIMIT_MAX,
    },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'business_settings', versionKey: false, timestamps: true },
);
businessSettingsSchema.index({ key: 1 }, { unique: true });

export const BusinessSettings = model('BusinessSettings', businessSettingsSchema);
