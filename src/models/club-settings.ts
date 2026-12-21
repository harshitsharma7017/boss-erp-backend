import { Schema, model } from 'mongoose';
import { CLUB_SETTINGS_DEFAULT, STAFF_QR_MODES } from '../contract';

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
clubSettingsSchema.index({ key: 1 }, { unique: true });

export const ClubSettingsModel = model('ClubSettings', clubSettingsSchema);
