import { Schema, model } from 'mongoose';
import { gymScoped } from './plugins/gym-scoped';

export const ABSENCE_RETENTION_DAYS = 400;
export const ALERT_STATUSES = ['claimed', 'sent', 'skipped'] as const;

/**
 * One absence of one member, identified by its anchor date (the first missed day). The sweep claims
 * the row (`alertStatus: 'claimed'`) before it notifies; a row made first by "Mark contacted" has
 * `alertStatus: null` and is claimed normally later. Staff-only data; never returned to members.
 */
const absenceSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /** IST date of the first missed day. */
    anchorDate: { type: String, required: true },
    membershipId: { type: Schema.Types.ObjectId, ref: 'Membership', default: null },
    trainerId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    alertStatus: { type: String, enum: [...ALERT_STATUSES, null], default: null },
    alertAt: { type: Date, default: null },
    notificationIds: { type: [Schema.Types.ObjectId], default: [] },
    daysAwayAtAlert: { type: Number, default: null },
    contactedAt: { type: Date, default: null },
    contactedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    createdAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'absences', versionKey: false },
);
absenceSchema.index({ memberId: 1, anchorDate: 1 }, { unique: true });
absenceSchema.index({ alertStatus: 1, alertAt: -1 });
absenceSchema.index({ createdAt: 1 }, { expireAfterSeconds: ABSENCE_RETENTION_DAYS * 86_400 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
absenceSchema.plugin(gymScoped);

export const Absence = model('Absence', absenceSchema);
