import { Schema, model } from 'mongoose';
import { ATTENDANCE_SOURCES, ATTENDANCE_STATUSES } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

const attendanceSchema = new Schema(
  {
    rosterEntryId: { type: Schema.Types.ObjectId, ref: 'RosterEntry', required: true },
    trainerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true },
    segment: { type: Number, min: 0, max: 1, required: true },
    // Snapshot of the segment times when recorded; later roster edits do not change it.
    segmentTimes: {
      type: new Schema({ start: String, end: String }, { _id: false }),
      required: true,
    },
    status: { type: String, enum: ATTENDANCE_STATUSES, required: true },
    scannedAt: { type: Date, default: null },
    lateMinutes: { type: Number, default: 0, required: true },
    source: { type: String, enum: ATTENDANCE_SOURCES, required: true },
  },
  { collection: 'attendance', timestamps: true },
);
attendanceSchema.index({ rosterEntryId: 1, segment: 1 }, { unique: true });
attendanceSchema.index({ date: 1, trainerId: 1 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
attendanceSchema.plugin(gymScoped);

export const Attendance = model('Attendance', attendanceSchema);
