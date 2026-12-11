import { bookingSchema, type Booking as BookingDto } from '../../contract';
import { Booking } from '../../models/booking';
import { User } from '../../models/user';

type BookingDoc = InstanceType<typeof Booking>;

/** Booking DTO for `meId`: the partner is shown by first name only (publicUserSchema shape). */
export function bookingDto(b: BookingDoc, meId: string, names: Map<string, string>): BookingDto {
  const partnerId = b.memberIds.map(String).find((m) => m !== meId) ?? '';
  return bookingSchema.parse({
    id: b.id,
    matchId: String(b.matchId),
    partner: { id: partnerId, firstName: names.get(partnerId) ?? '', role: 'member' },
    date: b.date,
    startTime: b.startTime,
    durationMin: b.durationMin,
    startsAt: b.startsAt.toISOString(),
    status: b.status,
    reminders: b.reminders.map((r) => ({
      kind: r.kind,
      sendAt: r.sendAt.toISOString(),
      status: r.status,
    })),
    createdAt: b.createdAt.toISOString(),
  });
}

export async function firstNames(ids: string[]): Promise<Map<string, string>> {
  const users = await User.find({ _id: { $in: ids } }, { firstName: 1 }).lean();
  return new Map(users.map((u) => [String(u._id), u.firstName]));
}

export async function bookingDtos(docs: BookingDoc[], meId: string): Promise<BookingDto[]> {
  const partners = docs.flatMap((b) => b.memberIds.map(String)).filter((m) => m !== meId);
  const names = await firstNames([...new Set(partners)]);
  return docs.map((b) => bookingDto(b, meId, names));
}

/** The next booked session of a match that has not started yet, or null. */
export async function nextBookingFor(matchId: string, meId: string, now: Date) {
  const b = await Booking.findOne({ matchId, status: 'booked', startsAt: { $gte: now } }).sort({
    startsAt: 1,
  });
  return b ? (await bookingDtos([b], meId))[0]! : null;
}
