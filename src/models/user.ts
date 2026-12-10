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
    // Optional contact only (not a login). Never selected by default, never returned by any API.
    phone: { type: String, unique: true, sparse: true, select: false },
    gender: { type: String, enum: GENDERS },
    // Members only; captured at front-desk creation for the 18+ check.
    dateOfBirth: { type: Date },
    status: { type: String, enum: USER_STATUSES, default: 'active', required: true },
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
