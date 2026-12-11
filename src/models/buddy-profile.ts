import { Schema, model } from 'mongoose';
import { BUDDY_GOALS, BUDDY_LEVELS, BUDDY_WORKOUT_TYPES } from '../contract';

const buddyProfileSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    // Always true while the document exists; kept for the TD-03 index.
    optedIn: { type: Boolean, default: true, required: true },
    goal: { type: String, enum: BUDDY_GOALS, required: true },
    usualSlot: { type: String, required: true }, // HH:mm
    workoutType: { type: String, enum: BUDDY_WORKOUT_TYPES, required: true },
    level: { type: String, enum: BUDDY_LEVELS, required: true },
    bio: { type: String, default: '', maxlength: 140 },
    womenOnly: { type: Boolean, default: false, required: true },
    consentAt: { type: Date, required: true },
    consentVersion: { type: String, required: true },
  },
  { collection: 'buddyProfiles', timestamps: true, versionKey: false },
);
buddyProfileSchema.index({ memberId: 1 }, { unique: true });
buddyProfileSchema.index({ optedIn: 1, usualSlot: 1, goal: 1 });

export const BuddyProfile = model('BuddyProfile', buddyProfileSchema);
