import { Schema, model, type InferSchemaType } from 'mongoose';
import { ROLES, USER_STATUSES } from '@boss/shared';

export const GENDERS = ['male', 'female', 'other'] as const;

const userSchema = new Schema(
  {
    role: { type: String, enum: ROLES, required: true },
    firstName: { type: String, required: true, trim: true },
    // Never selected by default; ask for it explicitly with .select('+phone') (login only).
    phone: { type: String, required: true, unique: true, select: false },
    gender: { type: String, enum: GENDERS, required: true },
    // Members only; captured at front-desk creation for the 18+ check.
    dateOfBirth: { type: Date },
    status: { type: String, enum: USER_STATUSES, default: 'active', required: true },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (_doc, ret: Record<string, unknown>) => {
        delete ret.phone;
        delete ret.__v;
        return ret;
      },
    },
  },
);

export type UserDoc = InferSchemaType<typeof userSchema>;
export const User = model('User', userSchema);
