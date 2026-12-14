import { istInstant } from '../../domain/attendance';
import { addDays, todayIst } from '../../domain/roster-rules';
import { KIND, oid } from './ids';
import { byKey } from './users';

/** Gym days as "days before today" per member. Rank (30 days): Rohan 20, Aarav 18, Meera 10, Kabir 3. */
export const CHECK_IN_DAYS: Record<string, number[]> = {
  // 18 gym days ending yesterday, with one- and two-day rests: active, not checked in today.
  aarav: [1, 2, 3, 6, 7, 8, 10, 11, 13, 14, 15, 17, 18, 20, 21, 22, 24, 25],
  // 25 days in a row long ago (best 25), then 3 days ending 6 days ago: ended.
  kabir: [6, 7, 8, ...Array.from({ length: 25 }, (_, i) => 40 + i)],
  rohan: Array.from({ length: 20 }, (_, i) => i),
  meera: Array.from({ length: 10 }, (_, i) => i * 2),
  // Opted out of the ranking: still has his own visits.
  ishaan: [3, 4, 5, 8, 9, 12, 13, 16],
  // Diya has none.
};

/** Member check-ins plus one voided scan today (Ishaan), so the staff list shows every state. */
export function buildCheckIns(now: Date) {
  const today = todayIst(now);
  let n = 0;
  const rows = Object.entries(CHECK_IN_DAYS).flatMap(([key, offsets], k) =>
    offsets.map((back) => {
      const date = addDays(today, -back);
      const at =
        back === 0
          ? new Date(now.getTime() - (k + 1) * 7 * 60_000)
          : new Date(istInstant(date, '06:00').getTime() + (k * 11 + (back % 5) * 7) * 60_000);
      return {
        _id: oid(KIND.checkIn, ++n),
        memberId: byKey(key)._id,
        date,
        at,
        voidedAt: null as Date | null,
        voidedBy: null as unknown,
        createdAt: at,
      };
    }),
  );
  const at = new Date(now.getTime() - 50 * 60_000);
  rows.push({
    _id: oid(KIND.checkIn, ++n),
    memberId: byKey('ishaan')._id,
    date: today,
    at,
    voidedAt: new Date(at.getTime() + 5 * 60_000),
    voidedBy: byKey('admin')._id,
    createdAt: at,
  });
  return rows;
}
