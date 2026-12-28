import { Schema, model } from 'mongoose';
import { gymScoped } from './plugins/gym-scoped';

const channelSchema = new Schema(
  {
    slug: { type: String, required: true },
    name: { type: String, required: true },
    order: { type: Number, required: true },
    active: { type: Boolean, default: true, required: true },
  },
  { collection: 'channels', versionKey: false },
);
channelSchema.index({ gymId: 1, slug: 1 }, { unique: true });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
channelSchema.plugin(gymScoped);

export const Channel = model('Channel', channelSchema);
