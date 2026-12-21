import { Schema, model } from 'mongoose';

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

export const CallTranscript = model('CallTranscript', callTranscriptSchema);
