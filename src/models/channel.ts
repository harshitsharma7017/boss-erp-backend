import { Schema, model } from 'mongoose';

const channelSchema = new Schema(
  {
    slug: { type: String, required: true },
    name: { type: String, required: true },
    order: { type: Number, required: true },
    active: { type: Boolean, default: true, required: true },
  },
  { collection: 'channels', versionKey: false },
);
channelSchema.index({ slug: 1 }, { unique: true });

export const Channel = model('Channel', channelSchema);
