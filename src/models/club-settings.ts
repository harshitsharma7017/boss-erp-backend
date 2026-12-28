import { Schema, model } from 'mongoose';
import { CLUB_SETTINGS_DEFAULT, STAFF_QR_MODES } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

/** Club-wide switches, one row (key `default`). No row means the defaults. */
const clubSettingsSchema = new Schema(
  {
    key: { type: String, required: true, default: 'default' },
    leaderboardNames: {
      type: Boolean,
      required: true,
      default: CLUB_SETTINGS_DEFAULT.leaderboardNames,
    },
    staffQrMode: {
      type: String,
      enum: STAFF_QR_MODES,
      required: true,
      default: CLUB_SETTINGS_DEFAULT.staffQrMode,
    },
    memberPass: { type: Boolean, required: true, default: CLUB_SETTINGS_DEFAULT.memberPass },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'club_settings', versionKey: false, timestamps: true },
);
clubSettingsSchema.index({ gymId: 1, key: 1 }, { unique: true });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
clubSettingsSchema.plugin(gymScoped);

export const ClubSettingsModel = model('ClubSettings', clubSettingsSchema);
