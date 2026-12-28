import { Schema, model } from 'mongoose';
import { gymScoped } from './plugins/gym-scoped';

const segmentSchema = new Schema({ start: String, end: String }, { _id: false });

const rosterEntrySchema = new Schema(
  {
    trainerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true }, // IST calendar day, YYYY-MM-DD
    // Built-in code, CUSTOM, or an owner-made X_ code (validated by the API).
    shiftCode: { type: String, required: true },
    // null for CUSTOM entries
    shiftTypeId: { type: Schema.Types.ObjectId, ref: 'ShiftType', default: null },
    // Snapshot, always authoritative: editing a shift type never changes existing entries.
    segments: { type: [segmentSchema], default: [] },
    note: { type: String, maxlength: 140, default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { collection: 'rosterEntries', timestamps: true },
);
rosterEntrySchema.index({ trainerId: 1, date: 1 }, { unique: true });
rosterEntrySchema.index({ date: 1 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
rosterEntrySchema.plugin(gymScoped);

export const RosterEntry = model('RosterEntry', rosterEntrySchema);
