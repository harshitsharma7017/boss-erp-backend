import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { TASK_NOTE_MAX, TASK_STATUSES, TASK_TITLE_MAX } from '../contract';
import { nullableDate } from './finance-fields';
import { gymScoped } from './plugins/gym-scoped';

/**
 * A staff task on the Plan, In progress, Done board. `doneAt` is set by `doneAtFor` whenever status is
 * written (updateOne bypasses hooks, so there are none). Tasks are deleted outright: they hold no
 * money or personal data.
 */
const staffTaskSchema = new Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: TASK_TITLE_MAX },
    note: { type: String, default: '', maxlength: TASK_NOTE_MAX },
    assigneeId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    dueOn: nullableDate,
    status: { type: String, enum: TASK_STATUSES, default: 'plan', required: true },
    doneAt: { type: Date, default: null },
    clientId: { type: String, required: true },
  },
  { collection: 'staff_tasks', versionKey: false, timestamps: true },
);
staffTaskSchema.index({ createdBy: 1, clientId: 1 }, { unique: true }); // idempotent create
staffTaskSchema.index({ assigneeId: 1, status: 1, dueOn: 1 }); // My work and the open count
staffTaskSchema.index({ status: 1, updatedAt: -1 }); // the board

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
staffTaskSchema.plugin(gymScoped);

export const StaffTask = model('StaffTask', staffTaskSchema);
export type StaffTaskRow = InferSchemaType<typeof staffTaskSchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};
