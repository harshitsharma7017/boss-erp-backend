import { Schema, model } from 'mongoose';
import { TRAINER_CLIENT_LIMIT_DEFAULT, TRAINER_CLIENT_LIMIT_MAX } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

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
businessSettingsSchema.index({ gymId: 1, key: 1 }, { unique: true });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
businessSettingsSchema.plugin(gymScoped);

export const BusinessSettings = model('BusinessSettings', businessSettingsSchema);
