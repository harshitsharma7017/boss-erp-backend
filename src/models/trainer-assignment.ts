import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { ASSIGNMENT_REASONS } from '../contract';
import { nullableDate, requiredDate } from './finance-fields';

/**
 * One row per stretch a trainer was assigned to a membership: written on sale, on every reassignment
 * and on a membership void, so a client list can always be traced back. `reason` is the last event
 * on the row: membership_start or reassigned when it opened, membership_void when a void closed it.
 */
const assignmentSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    trainerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    membershipId: { type: Schema.Types.ObjectId, ref: 'Membership', required: true },
    from: requiredDate,
    to: nullableDate,
    reason: { type: String, enum: ASSIGNMENT_REASONS, required: true },
    by: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    at: { type: Date, required: true },
  },
  { collection: 'trainer_assignments', versionKey: false },
);
assignmentSchema.index({ trainerId: 1, to: 1, from: -1 });
assignmentSchema.index({ memberId: 1, at: -1 });
assignmentSchema.index({ membershipId: 1, to: 1 });

export const TrainerAssignment = model('TrainerAssignment', assignmentSchema);
export type TrainerAssignmentRow = InferSchemaType<typeof assignmentSchema> & {
  _id: Types.ObjectId;
};
