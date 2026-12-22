import { Schema, model, type InferSchemaType } from 'mongoose';
import { ROLES, USER_STATUSES } from '../contract';

export const GENDERS = ['male', 'female', 'other'] as const;

const userSchema = new Schema(
  {
    role: { type: String, enum: ROLES, required: true },
    firstName: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, trim: true, lowercase: true },
    // Never selected by default; ask for it with .select('+passwordHash') (login, change password).
    passwordHash: { type: String, select: false },
    mustChangePassword: { type: Boolean, default: false, required: true },
    // Bumped on password change/reset and suspension; sessions carry it and must match.
    tokenVersion: { type: Number, default: 0, required: true },
    // Required for new users (not a login); older users may lack it. Never selected by default.
    // Returned only to the user themself and to owner/admin for users they manage; never in buddy or feed.
    phone: { type: String, unique: true, sparse: true, select: false },
    gender: { type: String, enum: GENDERS },
    // Members only; captured at front-desk creation for the 18+ check.
    dateOfBirth: { type: Date },
    // Gym Buddy: set by staff after checking in person; cleared when gender moves away from female.
    womenOnlyVerifiedAt: { type: Date, default: null },
    womenOnlyVerifiedBy: { type: Schema.Types.ObjectId, default: null },
    // Set by moderation; the member cannot opt in again until cleared.
    buddyRestrictedAt: { type: Date, default: null },
    buddyRestrictedBy: { type: Schema.Types.ObjectId, default: null },
    // Set by Community moderation (Sprint 6); read by feed eligibility and visibility.
    feedRestrictedAt: { type: Date, default: null },
    feedRestrictedBy: { type: Schema.Types.ObjectId, default: null },
    // Members: leave the gym ranking (own rank hidden, not counted for others).
    rankingOptOut: { type: Boolean, default: false, required: true },
    // Profile photo: a Media row of kind 'avatar'. Null means initials.
    avatarMediaId: { type: Schema.Types.ObjectId, ref: 'Media', default: null },
    // Diet: the member's daily targets. Null means the defaults.
    nutritionGoals: {
      type: new Schema(
        {
          kcal: { type: Number, required: true },
          proteinG: { type: Number, required: true },
          carbsG: { type: Number, required: true },
          fatG: { type: Number, required: true },
          updatedAt: { type: Date, required: true },
        },
        { _id: false },
      ),
      default: null,
    },
    // Diet: agreed to send meal photos to the AI service. Cleared on withdrawal.
    dietAiConsent: {
      type: new Schema(
        { version: { type: String, required: true }, at: { type: Date, required: true } },
        { _id: false },
      ),
      default: null,
    },
    /** One-time consent for AI progress insights (`progress-ai-v1`); null until given or after withdrawal. */
    progressAiConsent: {
      type: new Schema(
        { version: { type: String, required: true }, at: { type: Date, required: true } },
        { _id: false },
      ),
      default: null,
    },
    status: { type: String, enum: USER_STATUSES, default: 'active', required: true },
    // Member entry pass: a random 16-character value, no personal data, created on the first pass fetch.
    // Absent until then (the unique index is sparse). Never selected by default.
    passRef: { type: String, unique: true, sparse: true, select: false },
    // Water: the member's daily goal in ml. Null means the default (3,000).
    waterGoalMl: { type: Number, default: null },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (_doc, ret: Record<string, unknown>) => {
        delete ret.phone;
        delete ret.passwordHash;
        delete ret.__v;
        return ret;
      },
    },
  },
);

export type UserDoc = InferSchemaType<typeof userSchema>;
export const User = model('User', userSchema);
