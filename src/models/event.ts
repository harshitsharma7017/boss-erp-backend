import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { EVENT_STATUSES } from '../contract';
import { embeddedMediaSchema } from './embedded-media';
import { gymScoped } from './plugins/gym-scoped';

/** A gym event made by owner or admin. IST date and times; startsAt and endsAt are derived. */
const eventSchema = new Schema(
  {
    title: { type: String, required: true },
    description: { type: String, default: '' },
    date: { type: String, required: true },
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    location: { type: String, required: true },
    photo: { type: embeddedMediaSchema, default: null },
    status: { type: String, enum: EVENT_STATUSES, default: 'scheduled', required: true },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    cancelReason: { type: String, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientId: { type: String, required: true },
  },
  { collection: 'events', versionKey: false, timestamps: true },
);
eventSchema.index({ status: 1, startsAt: 1, _id: 1 });
eventSchema.index({ endsAt: 1 });
eventSchema.index({ createdBy: 1, clientId: 1 }, { unique: true });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
eventSchema.plugin(gymScoped);

export const GymEventModel = model('Event', eventSchema);
/** A lean event row. */
export type EventRow = InferSchemaType<typeof eventSchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};
