import { Schema, model } from 'mongoose';
import { BUDDY_INVITE_STATUSES } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

export const INVITE_CANCEL_REASONS = [
  'withdrawn',
  'blocked',
  'opt_out',
  'restricted',
  'ineligible',
] as const;

const buddyInviteSchema = new Schema(
  {
    fromId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    toId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    pairKey: { type: String, required: true }, // min(id):max(id)
    status: { type: String, enum: BUDDY_INVITE_STATUSES, default: 'pending', required: true },
    cancelReason: { type: String, enum: INVITE_CANCEL_REASONS, default: null },
    expiresAt: { type: Date, required: true },
    respondedAt: { type: Date, default: null },
  },
  { collection: 'buddyInvites', timestamps: true, versionKey: false },
);
buddyInviteSchema.index(
  { pairKey: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' } },
);
buddyInviteSchema.index({ toId: 1, status: 1, createdAt: -1 });
buddyInviteSchema.index({ fromId: 1, createdAt: -1 });
buddyInviteSchema.index({ status: 1, expiresAt: 1 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
buddyInviteSchema.plugin(gymScoped);

export const BuddyInvite = model('BuddyInvite', buddyInviteSchema);

export const pairKey = (a: string, b: string): string => (a < b ? `${a}:${b}` : `${b}:${a}`);
