import { Schema, model } from 'mongoose';
import {
  CALL_LANGS,
  CALL_LEAD_STATUSES,
  CALL_OUTCOMES,
  INQUIRY_GOALS,
  INQUIRY_TIMES,
} from '../contract';
import { gymScoped } from './plugins/gym-scoped';

export const CALL_LOG_RETENTION_DAYS = 180;

/**
 * One AI-receptionist call. Only the last four digits of the caller's number are kept; the full
 * number is held in memory while the call is processed, and on the inquiry it creates. Deleted 180
 * days after it was received (`purgeAt`, a TTL index).
 */
const callLogSchema = new Schema(
  {
    provider: { type: String, required: true },
    providerCallId: { type: String, required: true },
    startedAt: { type: Date, required: true },
    endedAt: { type: Date, default: null },
    durationSec: { type: Number, default: null },
    /** Empty when the caller sent no digits (hidden number). */
    callerTail: { type: String, default: '', match: /^\d{0,4}$/ },
    language: { type: String, enum: CALL_LANGS, default: null },
    outcome: { type: String, enum: CALL_OUTCOMES, required: true },
    summary: { type: String, default: null },
    lead: {
      type: new Schema(
        {
          name: { type: String, required: true },
          goal: { type: String, enum: INQUIRY_GOALS, default: null },
          preferredTime: { type: String, enum: INQUIRY_TIMES, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    leadStatus: { type: String, enum: CALL_LEAD_STATUSES, required: true },
    inquiryId: { type: Schema.Types.ObjectId, ref: 'Inquiry', default: null },
    memberId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    hasTranscript: { type: Boolean, required: true, default: false },
    receivedAt: { type: Date, required: true },
    purgeAt: { type: Date, required: true },
  },
  { collection: 'call_logs', versionKey: false },
);
callLogSchema.index({ provider: 1, providerCallId: 1 }, { unique: true });
callLogSchema.index({ receivedAt: -1, _id: -1 });
callLogSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
callLogSchema.plugin(gymScoped);

export const CallLog = model('CallLog', callLogSchema);
