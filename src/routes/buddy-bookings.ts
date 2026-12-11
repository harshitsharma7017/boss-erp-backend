import { Router } from 'express';
import mongoose, { isValidObjectId } from 'mongoose';
import { bookingSuggestionSchema, bookingsResponseSchema, createBookingSchema } from '../contract';
import type { AppContext } from '../context';
import {
  DAY_MS,
  MAX_UPCOMING_PER_MATCH,
  SESSION_MINUTES,
  overlaps,
  reminderSchedule,
  suggestSession,
  validateSession,
} from '../domain/buddy';
import { istInstant } from '../domain/attendance';
import { HttpError } from '../lib/http-error';
import { Booking } from '../models/booking';
import { BuddyMatch } from '../models/buddy-match';
import { BuddyProfile } from '../models/buddy-profile';
import { requireOptedIn } from '../services/buddy/access';
import { bookingDtos } from '../services/buddy/bookings';

/** Joint booking routes; mounted inside the buddy router (member-only, rate limited). */
export function buddyBookingsRouter(ctx: AppContext): Router {
  const router = Router();
  const { clock, notifier } = ctx;
  const err = (status: number, code: string, msg: string) => new HttpError(status, msg, code);

  async function loadMatch(id: string | undefined, meId: string) {
    const match =
      id && isValidObjectId(id)
        ? await BuddyMatch.findOne({
            _id: id,
            status: 'active',
            $or: [{ aId: meId }, { bId: meId }],
          })
        : null;
    if (!match) throw err(404, 'match_not_found', 'Match not found');
    return match;
  }

  async function suggestionFor(match: InstanceType<typeof BuddyMatch>, meId: string, now: Date) {
    const ids = [String(match.aId), String(match.bId)];
    const profiles = await BuddyProfile.find({ memberId: { $in: ids } }).lean();
    const mine = profiles.find((p) => String(p.memberId) === meId);
    const theirs = profiles.find((p) => String(p.memberId) !== meId);
    if (!mine || !theirs) throw err(404, 'match_not_found', 'Match not found');
    return suggestSession({
      slotA: mine.usualSlot,
      slotB: theirs.usualSlot,
      bookerSlot: mine.usualSlot,
      now,
    });
  }

  router.get('/matches/:id/booking-suggestion', async (req, res) => {
    const now = clock();
    const me = await requireOptedIn(req.user!.id, now);
    const match = await loadMatch(req.params.id, me.memberId);
    res.json(bookingSuggestionSchema.parse(await suggestionFor(match, me.memberId, now)));
  });

  router.post('/matches/:id/book', async (req, res) => {
    const input = createBookingSchema.parse(req.body ?? {});
    const now = clock();
    const me = await requireOptedIn(req.user!.id, now);
    const match = await loadMatch(req.params.id, me.memberId);
    const when =
      input.date && input.startTime
        ? { date: input.date, startTime: input.startTime }
        : await suggestionFor(match, me.memberId, now);
    const invalid = validateSession({ ...when, now });
    if (invalid) {
      throw err(400, invalid, 'That time cannot be booked');
    }
    const startsAt = istInstant(when.date, when.startTime);
    const partnerId = String(match.aId) === me.memberId ? String(match.bId) : String(match.aId);
    const memberIds = [me.memberId, partnerId];

    if (await Booking.exists({ matchId: match._id, startsAt, status: 'booked' })) {
      throw err(409, 'booking_exists', 'That session is already booked');
    }
    const window = SESSION_MINUTES * 60_000;
    const nearby = await Booking.find({
      memberIds: { $in: memberIds },
      status: 'booked',
      startsAt: {
        $gt: new Date(startsAt.getTime() - window),
        $lt: new Date(startsAt.getTime() + window),
      },
    }).lean();
    if (nearby.some((b) => overlaps(b.startsAt, startsAt))) {
      throw err(409, 'booking_conflict', 'One of you already has a session at that time');
    }
    const upcoming = await Booking.countDocuments({
      matchId: match._id,
      status: 'booked',
      startsAt: { $gte: now },
    });
    if (upcoming >= MAX_UPCOMING_PER_MATCH) {
      throw err(409, 'booking_limit', 'You already have the maximum number of upcoming sessions');
    }

    const ids: string[] = [];
    let created!: InstanceType<typeof Booking>;
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        ids.length = 0;
        [created] = (await Booking.create(
          [
            {
              matchId: match._id,
              memberIds,
              createdBy: me.memberId,
              ...when,
              startsAt,
              reminders: reminderSchedule(startsAt, now),
            },
          ],
          { session },
        )) as [InstanceType<typeof Booking>];
        ids.push(
          ...(await notifier.notify(
            [partnerId],
            'booking_created',
            {
              bookingId: created.id,
              memberId: me.memberId,
              firstName: me.firstName,
              date: when.date,
              startTime: when.startTime,
            },
            { session },
          )),
        );
      });
    } catch (e) {
      if ((e as { code?: number }).code === 11000) {
        throw err(409, 'booking_exists', 'That session is already booked');
      }
      throw e;
    } finally {
      await session.endSession();
    }
    await notifier.dispatch(ids);
    const [dto] = await bookingDtos([created], me.memberId);
    res.status(201).json({ booking: dto });
  });

  router.get('/bookings', async (req, res) => {
    const scope = req.query.scope ?? 'upcoming';
    if (scope !== 'upcoming' && scope !== 'past') {
      throw HttpError.badRequest('scope must be upcoming or past');
    }
    const now = clock();
    const me = await requireOptedIn(req.user!.id, now);
    const mine = { memberIds: me.memberId };
    const docs =
      scope === 'upcoming'
        ? await Booking.find({ ...mine, status: 'booked', startsAt: { $gte: now } }).sort({
            startsAt: 1,
          })
        : await Booking.find({
            ...mine,
            $or: [
              { startsAt: { $lt: now, $gte: new Date(now.getTime() - 30 * DAY_MS) } },
              { status: 'cancelled', startsAt: { $gte: now } },
            ],
          }).sort({ startsAt: -1 });
    res.json(bookingsResponseSchema.parse({ bookings: await bookingDtos(docs, me.memberId) }));
  });

  router.post('/bookings/:id/cancel', async (req, res) => {
    const now = clock();
    const me = await requireOptedIn(req.user!.id, now);
    const id = req.params.id;
    const booking =
      id && isValidObjectId(id) ? await Booking.findOne({ _id: id, memberIds: me.memberId }) : null;
    if (!booking) throw err(404, 'booking_not_found', 'Booking not found');
    const ids: string[] = [];
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        ids.length = 0;
        const updated = await Booking.findOneAndUpdate(
          { _id: booking._id, status: 'booked', startsAt: { $gt: now } },
          { $set: { status: 'cancelled', cancelledBy: me.memberId, cancelReason: 'member' } },
          { session, returnDocument: 'after' },
        );
        if (!updated) {
          throw err(409, 'booking_not_cancellable', 'That session cannot be cancelled');
        }
        for (const r of updated.reminders) if (r.status === 'pending') r.status = 'cancelled';
        await updated.save({ session });
        const partnerId = updated.memberIds.map(String).find((m) => m !== me.memberId)!;
        ids.push(
          ...(await notifier.notify(
            [partnerId],
            'booking_cancelled',
            {
              bookingId: updated.id,
              memberId: me.memberId,
              firstName: me.firstName,
              date: updated.date,
              startTime: updated.startTime,
            },
            { session },
          )),
        );
      });
    } finally {
      await session.endSession();
    }
    await notifier.dispatch(ids);
    const fresh = (await Booking.findById(booking._id))!;
    const [dto] = await bookingDtos([fresh], me.memberId);
    res.json({ booking: dto });
  });

  return router;
}
