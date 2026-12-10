import { Schema, model } from 'mongoose';
import { ROSTER_ENTRY_CODES } from '../contract';

const segmentSchema = new Schema({ start: String, end: String }, { _id: false });

const rosterEntrySchema = new Schema(
  {
    trainerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true }, // IST calendar day, YYYY-MM-DD
    shiftCode: { type: String, enum: ROSTER_ENTRY_CODES, required: true },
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

export const RosterEntry = model('RosterEntry', rosterEntrySchema);
