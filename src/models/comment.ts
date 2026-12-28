import { Schema, model, type InferSchemaType } from 'mongoose';
import { CONTENT_STATUSES, ROLES } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

const commentSchema = new Schema(
  {
    postId: { type: Schema.Types.ObjectId, ref: 'Post', required: true },
    /** Null for a top-level comment. A reply points at its top-level comment (one level only). */
    parentId: { type: Schema.Types.ObjectId, ref: 'Comment', default: null },
    authorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    authorRole: { type: String, enum: ROLES, required: true },
    body: { type: String, required: true, minlength: 1, maxlength: 500 },
    status: { type: String, enum: CONTENT_STATUSES, default: 'published', required: true },
    /** Root comment id when a reply's status was set because its root changed. */
    cascadedFrom: { type: Schema.Types.ObjectId, default: null },
    /** Top-level comments only: recounted from published replies. */
    replyCount: { type: Number, default: 0, min: 0, required: true },
    clientId: { type: String },
    removedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    removedAt: { type: Date, default: null },
    hiddenBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    hiddenAt: { type: Date, default: null },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    deletedAt: { type: Date, default: null },
    createdAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'comments', versionKey: false },
);
commentSchema.index({ postId: 1, parentId: 1, status: 1, createdAt: 1, _id: 1 });
commentSchema.index({ authorId: 1, createdAt: -1 });
commentSchema.index(
  { authorId: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } },
);

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
commentSchema.plugin(gymScoped);

export const Comment = model('Comment', commentSchema);
export type CommentDoc = InferSchemaType<typeof commentSchema> & { id: string };
