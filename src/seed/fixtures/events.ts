import { istInstant } from '../../domain/attendance';
import { addDays, todayIst } from '../../domain/roster-rules';
import { KIND, oid } from './ids';
import { byKey } from './users';

const event = (
  n: number,
  date: string,
  startTime: string,
  endTime: string,
  fields: { title: string; description: string; location: string },
  by: string,
) => ({
  _id: oid(KIND.event, n),
  ...fields,
  date,
  startTime,
  endTime,
  startsAt: istInstant(date, startTime),
  endsAt: istInstant(date, endTime),
  status: 'scheduled' as 'scheduled' | 'cancelled',
  cancelledAt: null as Date | null,
  cancelledBy: null as unknown,
  cancelReason: null as string | null,
  createdBy: byKey(by)._id,
  updatedBy: byKey(by)._id,
  clientId: `seed-event-${n}`,
  /** Index into the seed images, or null for no photo. */
  mediaSeed: null as number | null,
});

/** HYROX Bootcamp tomorrow (with a photo), one cancelled and one past event. */
export function buildEvents(now: Date) {
  const today = todayIst(now);
  const hyrox = event(
    1,
    addDays(today, 1),
    '06:00',
    '07:00',
    {
      title: 'HYROX Bootcamp',
      description:
        'A one-hour HYROX-style session: running intervals, sled push, wall balls and burpee broad jumps. All levels welcome; bring water and a towel.',
      location: 'Boss Gandhipark',
    },
    'admin',
  );
  const cancelled = event(
    2,
    addDays(today, 3),
    '08:00',
    '09:00',
    {
      title: 'Sunday Mobility Class',
      description: 'Forty-five minutes of mobility and stretching for stiff hips and shoulders.',
      location: 'BOSS Fitness studio',
    },
    'owner',
  );
  const past = event(
    3,
    addDays(today, -7),
    '18:00',
    '19:30',
    {
      title: 'Deadlift Clinic',
      description: 'Technique clinic: set-up, bracing and safe lockout.',
      location: 'BOSS Fitness main floor',
    },
    'owner',
  );
  return [
    { ...hyrox, mediaSeed: 0 },
    {
      ...cancelled,
      status: 'cancelled' as const,
      cancelledAt: new Date(now.getTime() - 3_600_000),
      cancelledBy: byKey('owner')._id,
      cancelReason: 'Coach unavailable',
    },
    past,
  ];
}
