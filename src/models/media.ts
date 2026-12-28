import { Schema, model, type InferSchemaType } from 'mongoose';
import { MEDIA_KINDS } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

export const MEDIA_STATUSES = ['pending', 'attached', 'deleted'] as const;

const variant = {
  key: { type: String, required: true },
  width: { type: Number, required: true },
  height: { type: Number, required: true },
  bytes: { type: Number, required: true },
};

/** Tracks ownership, idempotency and cleanup of an upload. Posts and stories embed what they show. */
const mediaSchema = new Schema(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: [...MEDIA_KINDS, 'avatar', 'meal'], required: true },
    status: { type: String, enum: MEDIA_STATUSES, default: 'pending', required: true },
    clientId: { type: String, required: true },
    width: { type: Number, required: true },
    height: { type: Number, required: true },
    blurhash: { type: String, required: true },
    variants: {
      full: { type: new Schema(variant, { _id: false }), required: true },
      medium: { type: new Schema(variant, { _id: false }), required: true },
      thumb: { type: new Schema(variant, { _id: false }), required: true },
    },
    attachedTo: {
      type: new Schema(
        {
          type: { type: String, enum: ['post', 'story', 'event', 'meal'], required: true },
          id: { type: Schema.Types.ObjectId, required: true },
        },
        { _id: false },
      ),
      default: null,
    },
    expiresAt: { type: Date, default: null },
    /** Set while an open report needs the files; the sweep skips held media. */
    evidenceHold: { type: Boolean, default: false, required: true },
    /** Moderated or actioned media is kept until this date; null means normal cleanup. */
    retainUntil: { type: Date, default: null },
    createdAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'media', versionKey: false },
);
mediaSchema.index({ ownerId: 1, clientId: 1 }, { unique: true });
mediaSchema.index({ status: 1, createdAt: 1 });
mediaSchema.index({ kind: 1, expiresAt: 1 });
mediaSchema.index({ ownerId: 1, createdAt: -1 });
mediaSchema.index({ evidenceHold: 1, retainUntil: 1 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
mediaSchema.plugin(gymScoped);

export const Media = model('Media', mediaSchema);
export type MediaDoc = InferSchemaType<typeof mediaSchema> & { id: string };
