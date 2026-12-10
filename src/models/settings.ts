import { Schema, model } from 'mongoose';

const blockSchema = new Schema({ start: String, end: String }, { _id: false });

/** Singleton document with key 'default'. */
const settingsSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: 'default' },
    blocks: {
      MORNING: { type: blockSchema, required: true },
      EVENING: { type: blockSchema, required: true },
    },
    graceMinutes: { type: Number, required: true, default: 0 },
    weekStartsOn: { type: String, enum: ['MONDAY'], required: true, default: 'MONDAY' },
    timezone: { type: String, required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { collection: 'settings', timestamps: true },
);

export const Settings = model('Settings', settingsSchema);
