import { Schema, model } from 'mongoose';
import { CALL_LANGS, CALL_SETTINGS_DEFAULT } from '../contract';

/** The AI receptionist's settings, one row (key `default`). No row means the defaults, which are off. */
const callSettingsSchema = new Schema(
  {
    key: { type: String, required: true, default: 'default' },
    enabled: { type: Boolean, required: true, default: CALL_SETTINGS_DEFAULT.enabled },
    hoursFrom: { type: String, required: true, default: CALL_SETTINGS_DEFAULT.hoursFrom },
    hoursTo: { type: String, required: true, default: CALL_SETTINGS_DEFAULT.hoursTo },
    languages: {
      type: [{ type: String, enum: CALL_LANGS }],
      default: CALL_SETTINGS_DEFAULT.languages,
    },
    greeting: { type: String, required: true, default: CALL_SETTINGS_DEFAULT.greeting },
    neverQuoteFees: {
      type: Boolean,
      required: true,
      default: CALL_SETTINGS_DEFAULT.neverQuoteFees,
    },
    handoff: { type: String, enum: ['front_desk'], default: 'front_desk' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'call_settings', versionKey: false, timestamps: true },
);
callSettingsSchema.index({ key: 1 }, { unique: true });

export const CallSettingsModel = model('CallSettings', callSettingsSchema);
