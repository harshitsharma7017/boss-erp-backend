import { Types } from 'mongoose';
import { addDays, todayIst } from '../../domain/roster-rules';
import { byKey } from './users';

/** Litres per day for Aarav, oldest first, ending yesterday (the same numbers as the Water preview). */
const LITRES = [2.25, 3.0, 1.75, 2.5, 3.0, 2.0, 2.75] as const;

/**
 * Data for the water, club-settings, XP, absence and AI-call features. Every phone number is absent:
 * the call logs hold the last four digits of made-up numbers (+9190000...) and nothing more.
 */
export function buildRemaining(now: Date) {
  const today = todayIst(now);
  const aarav = byKey('aarav')._id;
  const kabir = byKey('kabir')._id;
  const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000);
  const call = (n: number, minutesAgo: number, rest: Record<string, unknown>) => ({
    _id: new Types.ObjectId(`00001e${String(n).padStart(18, '0')}`),
    provider: 'generic',
    providerCallId: `seed-call-${n}`,
    startedAt: at(minutesAgo),
    receivedAt: at(minutesAgo),
    purgeAt: new Date(now.getTime() + 180 * 86_400_000),
    inquiryId: null,
    memberId: null,
    lead: null,
    language: 'en',
    hasTranscript: false,
    summary: null,
    ...rest,
  });
  return {
    aaravId: aarav,
    waterGoalMl: 3000,
    waterLogs: LITRES.map((litres, i) => ({
      memberId: aarav,
      date: addDays(today, i - LITRES.length),
      ml: Math.round(litres * 1000),
      createdAt: now,
      updatedAt: now,
    })),
    // Off, with the default greeting: the owner switches the receptionist on in the app.
    callLogs: [
      call(1, 120, {
        durationSec: 48,
        callerTail: '0412',
        outcome: 'not_lead',
        leadStatus: 'none',
        endedAt: at(119),
      }),
      call(2, 600, {
        durationSec: null,
        callerTail: '2290',
        language: null,
        outcome: 'voicemail',
        leadStatus: 'none',
        endedAt: null,
      }),
      call(3, 1500, {
        durationSec: 190,
        callerTail: '7755',
        outcome: 'existing_member',
        leadStatus: 'none',
        memberId: kabir,
        endedAt: at(1497),
      }),
    ],
  };
}
