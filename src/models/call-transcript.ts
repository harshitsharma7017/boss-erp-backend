import { Schema, model } from 'mongoose';
import { gymScoped } from './plugins/gym-scoped';

export const CALL_TRANSCRIPT_RETENTION_DAYS = 30;

/** What was said on a call, kept 30 days (a TTL index on `createdAt`), shorter than the call log. */
const callTranscriptSchema = new Schema(
  {
    callLogId: { type: Schema.Types.ObjectId, ref: 'CallLog', required: true },
    lines: [
      new Schema(
        {
          from: { type: String, enum: ['assistant', 'caller'], required: true },
          text: { type: String, required: true },
        },
        { _id: false },
      ),
    ],
    createdAt: { type: Date, required: true },
  },
  { collection: 'call_transcripts', versionKey: false },
);
callTranscriptSchema.index({ callLogId: 1 }, { unique: true });
callTranscriptSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: CALL_TRANSCRIPT_RETENTION_DAYS * 86400 },
);

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
callTranscriptSchema.plugin(gymScoped);

export const CallTranscript = model('CallTranscript', callTranscriptSchema);
