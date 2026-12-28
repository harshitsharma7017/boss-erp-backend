import { Schema, model, type InferSchemaType } from 'mongoose';
import { CONTENT_STATUSES, ROLES } from '../contract';
import { embeddedMediaSchema } from './embedded-media';
import { gymScoped } from './plugins/gym-scoped';

const storySchema = new Schema(
  {
    authorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    authorRole: { type: String, enum: ROLES, required: true },
    media: { type: embeddedMediaSchema, required: true },
    caption: { type: String, default: '', maxlength: 140 },
    isChallenge: { type: Boolean, default: false, required: true },
    pinned: { type: Boolean, default: false, required: true },
    status: { type: String, enum: CONTENT_STATUSES, default: 'published', required: true },
    hiddenBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    hiddenAt: { type: Date, default: null },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    deletedAt: { type: Date, default: null },
    clientId: { type: String },
    createdAt: { type: Date, default: Date.now, required: true },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'stories', versionKey: false },
);
storySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
storySchema.index({ status: 1, expiresAt: 1 });
storySchema.index({ authorId: 1, createdAt: -1 });
storySchema.index(
  { authorId: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } },
);

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
storySchema.plugin(gymScoped);

export const Story = model('Story', storySchema);
export type StoryDoc = InferSchemaType<typeof storySchema> & { id: string };
