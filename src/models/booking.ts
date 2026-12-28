import { Schema, model } from 'mongoose';
import { BOOKING_STATUSES, REMINDER_KINDS, REMINDER_STATUSES } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

export const BOOKING_CANCEL_REASONS = [
  'member',
  'blocked',
  'opt_out',
  'restricted',
  'ineligible',
] as const;

const reminderSchema = new Schema(
  {
    kind: { type: String, enum: REMINDER_KINDS, required: true },
    sendAt: { type: Date, required: true },
    status: { type: String, enum: REMINDER_STATUSES, default: 'pending', required: true },
    sentAt: { type: Date, default: null },
  },
  { _id: false },
);

const bookingSchema = new Schema(
  {
    // 'class' is reserved for when a classes collection exists.
    kind: { type: String, enum: ['slot'], default: 'slot', required: true },
    classId: { type: Schema.Types.ObjectId, default: null },
    matchId: { type: Schema.Types.ObjectId, ref: 'BuddyMatch', required: true },
    memberIds: { type: [Schema.Types.ObjectId], required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true }, // YYYY-MM-DD (IST)
    startTime: { type: String, required: true }, // HH:mm
    startsAt: { type: Date, required: true },
    durationMin: { type: Number, default: 60, required: true },
    status: { type: String, enum: BOOKING_STATUSES, default: 'booked', required: true },
    cancelledBy: { type: Schema.Types.ObjectId, default: null },
    cancelReason: { type: String, enum: BOOKING_CANCEL_REASONS, default: null },
    reminders: { type: [reminderSchema], default: [] },
  },
  { collection: 'bookings', timestamps: true, versionKey: false },
);
bookingSchema.index({ status: 1, 'reminders.sendAt': 1 });
bookingSchema.index({ memberIds: 1, startsAt: 1 });
bookingSchema.index(
  { matchId: 1, startsAt: 1 },
  { unique: true, partialFilterExpression: { status: 'booked' } },
);

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
bookingSchema.plugin(gymScoped);

export const Booking = model('Booking', bookingSchema);
