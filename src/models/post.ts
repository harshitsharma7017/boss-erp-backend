import { Schema, model, type InferSchemaType } from 'mongoose';
import { CONTENT_STATUSES, ROLES } from '../contract';
import { embeddedMediaSchema } from './embedded-media';
import { gymScoped } from './plugins/gym-scoped';

export const POST_STATUSES = CONTENT_STATUSES;

const postSchema = new Schema(
  {
    authorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    authorRole: { type: String, enum: ROLES, required: true },
    caption: { type: String, default: '', maxlength: 500 },
    channelId: { type: Schema.Types.ObjectId, ref: 'Channel', required: true },
    tags: { type: [String], default: [], validate: (v: string[]) => v.length <= 5 },
    status: { type: String, enum: POST_STATUSES, default: 'published', required: true },
    media: { type: [embeddedMediaSchema], default: [] },
    likeCount: { type: Number, default: 0, min: 0, required: true },
    commentCount: { type: Number, default: 0, min: 0, required: true },
    clientId: { type: String },
    removedAt: { type: Date, default: null },
    hiddenBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    hiddenAt: { type: Date, default: null },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    deletedAt: { type: Date, default: null },
    createdAt: { type: Date, default: Date.now, required: true },
    updatedAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'posts', versionKey: false },
);
postSchema.index({ status: 1, createdAt: -1, _id: -1 });
postSchema.index({ channelId: 1, status: 1, createdAt: -1 });
postSchema.index({ tags: 1, status: 1, createdAt: -1 });
postSchema.index({ authorId: 1, createdAt: -1 });
postSchema.index(
  { authorId: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } },
);

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
postSchema.plugin(gymScoped);

export const Post = model('Post', postSchema);
export type PostDoc = InferSchemaType<typeof postSchema> & { id: string };
