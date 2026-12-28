import { Schema, model } from 'mongoose';
import { gymScoped } from './plugins/gym-scoped';

const blockSchema = new Schema({ start: String, end: String }, { _id: false });

/** Singleton document with key 'default'. */
const settingsSchema = new Schema(
  {
    key: { type: String, required: true, default: 'default' }, // one per gym (index below)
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

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
settingsSchema.plugin(gymScoped);
settingsSchema.index({ gymId: 1, key: 1 }, { unique: true });

export const Settings = model('Settings', settingsSchema);
