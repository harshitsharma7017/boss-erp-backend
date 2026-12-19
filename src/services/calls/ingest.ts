import type { CallLeadStatus, CallOutcome, CallWebhookEvent } from '../../contract';
import { normaliseIndianMobile } from '../../domain/leads/phone';
import { withTx } from '../../lib/tx';
import { CallLog, CALL_LOG_RETENTION_DAYS } from '../../models/call-log';
import { CallTranscript } from '../../models/call-transcript';
import { User } from '../../models/user';
import { createSystemInquiry } from '../inquiries/system-create';

export interface IngestResult {
  accepted: true;
  duplicate: boolean;
}

const isDuplicate = (e: unknown) => (e as { code?: number }).code === 11000;
const OUTCOME_OF = {
  not_genuine: 'not_lead',
  voicemail: 'voicemail',
  unknown: 'unknown',
} as const;

/**
 * Stores one finished call and, for a genuine one with a name and an Indian mobile, files the lead.
 *
 * Privacy: the full number is held in memory here and on the inquiry it creates, never in the call
 * log (last four digits only). A suppressed or member caller keeps no name in the log. Idempotent: a
 * second delivery of the same provider call id changes nothing. A retry after a crash between the
 * inquiry and the log can add one "Called again" note to that inquiry, never a second inquiry.
 *
 * Failures are re-thrown generic: the error handler logs what it gets, and the number must not be in it.
 */
export async function ingestCall(
  provider: string,
  event: CallWebhookEvent,
  now: Date,
  suppressionKey: Buffer,
): Promise<IngestResult> {
  if (await CallLog.exists({ provider, providerCallId: event.callId })) {
    return { accepted: true, duplicate: true };
  }
  try {
    const phone = normaliseIndianMobile(event.from);
    const tail = event.from.replace(/\D/g, '').slice(-4);
    let outcome: CallOutcome;
    let leadStatus: CallLeadStatus = 'none';
    let inquiryId: string | null = null;
    let memberId: string | null = null;
    let keepLead = false;

    const member = phone ? await User.findOne({ role: 'member', phone }, { _id: 1 }).lean() : null;
    if (member) {
      outcome = 'existing_member';
      memberId = String(member._id);
    } else if (event.classification === 'genuine') {
      outcome = 'lead';
      if (event.lead && phone) {
        const made = await createSystemInquiry(
          'ai_call',
          {
            name: event.lead.name,
            phone,
            goal: event.lead.goal,
            preferredTime: event.lead.preferredTime,
            notes: event.lead.notes,
          },
          now,
          suppressionKey,
        );
        leadStatus = made.result;
        inquiryId = made.inquiryId;
        keepLead = made.result !== 'suppressed' && made.result !== 'member';
      } else {
        leadStatus = 'invalid';
        keepLead = Boolean(event.lead);
      }
    } else {
      outcome = OUTCOME_OF[event.classification];
    }

    const lines = event.transcript ?? [];
    try {
      await withTx(async (session) => {
        const [row] = await CallLog.create(
          [
            {
              provider,
              providerCallId: event.callId,
              startedAt: new Date(event.startedAt),
              endedAt: event.endedAt ? new Date(event.endedAt) : null,
              durationSec: event.durationSec,
              callerTail: tail,
              language: event.language,
              outcome,
              summary: event.summary ?? null,
              lead:
                keepLead && event.lead
                  ? {
                      name: event.lead.name,
                      goal: event.lead.goal ?? null,
                      preferredTime: event.lead.preferredTime ?? null,
                    }
                  : null,
              leadStatus,
              inquiryId,
              memberId,
              hasTranscript: lines.length > 0,
              receivedAt: now,
              purgeAt: new Date(now.getTime() + CALL_LOG_RETENTION_DAYS * 86_400_000),
            },
          ],
          { session },
        );
        if (lines.length > 0) {
          await CallTranscript.create([{ callLogId: row!._id, lines, createdAt: now }], {
            session,
          });
        }
      });
    } catch (e) {
      if (isDuplicate(e)) return { accepted: true, duplicate: true }; // a concurrent delivery won
      throw e;
    }
    return { accepted: true, duplicate: false };
  } catch {
    // No cause attached: it could hold the caller's number.
    throw new Error('call ingest failed');
  }
}
