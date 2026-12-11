import { Router } from 'express';
import mongoose, { isValidObjectId, type ClientSession, type Types } from 'mongoose';
import {
  createInviteResponseSchema,
  createInviteSchema,
  invitesResponseSchema,
  matchesResponseSchema,
} from '../contract';
import type { AppContext } from '../context';
import {
  DAY_MS,
  DECLINE_COOLDOWN_DAYS,
  INVITE_TTL_DAYS,
  decideInvite,
  scorePair,
} from '../domain/buddy';
import { HttpError } from '../lib/http-error';
import { BuddyInvite, pairKey } from '../models/buddy-invite';
import { BuddyMatch } from '../models/buddy-match';
import { BuddyProfile } from '../models/buddy-profile';
import { BuddySkip } from '../models/buddy-skip';
import { Notification } from '../models/notification';
import { User } from '../models/user';
import { requireOptedIn } from '../services/buddy/access';
import { nextBookingFor } from '../services/buddy/bookings';
import { inviteDto, matchDto, personDto, reasonDtos } from '../services/buddy/dto';
import { rankFor } from '../services/buddy/pool';

const notFound = (code: string, msg: string) => new HttpError(404, msg, code);
const conflict = (code: string, msg: string) => new HttpError(409, msg, code);

/** Invite and match routes; mounted inside the buddy router (member-only, rate limited). */
export function buddyInvitesRouter(ctx: AppContext): Router {
  const router = Router();
  const { clock, notifier } = ctx;

  async function inTransaction<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await mongoose.startSession();
    try {
      let out!: T;
      await session.withTransaction(async () => {
        out = await fn(session);
      });
      return out;
    } finally {
      await session.endSession();
    }
  }

  const matchFor = async (
    match: { _id: unknown; aId: unknown; bId: unknown; createdAt: Date; celebratedBy: unknown[] },
    meId: string,
  ) => {
    const partnerId = String(match.aId) === meId ? String(match.bId) : String(match.aId);
    const [mine, theirs, partner] = await Promise.all([
      BuddyProfile.findOne({ memberId: meId }).lean(),
      BuddyProfile.findOne({ memberId: partnerId }).lean(),
      User.findById(partnerId, { firstName: 1 }).lean(),
    ]);
    if (!mine || !theirs || !partner) return null;
    const { reasons } = scorePair(mine, theirs);
    return matchDto({
      id: String(match._id),
      partner: personDto(partnerId, partner.firstName),
      usualSlot: theirs.usualSlot,
      goal: theirs.goal,
      level: theirs.level,
      workoutType: theirs.workoutType,
      bio: theirs.bio ?? '',
      reasons: reasonDtos(reasons),
      createdAt: match.createdAt.toISOString(),
      celebrate: !match.celebratedBy.some((x) => String(x) === meId),
      nextBooking: await nextBookingFor(String(match._id), meId, clock()),
    });
  };

  /** Creates the match for an accepted invite inside the transaction. */
  async function createMatch(
    session: ClientSession,
    invite: { _id: Types.ObjectId; fromId: unknown; toId: unknown },
    celebrate: string[],
  ) {
    const [a, b] = [String(invite.fromId), String(invite.toId)].sort() as [string, string];
    const [match] = await BuddyMatch.create(
      [
        {
          aId: a,
          bId: b,
          pairKey: pairKey(a, b),
          inviteId: invite._id,
          celebratedBy: celebrate,
        },
      ],
      { session },
    );
    return match!;
  }

  router.get('/invites', async (req, res) => {
    const me = await requireOptedIn(req.user!.id, clock());
    const now = clock();
    const rows = await BuddyInvite.find({
      status: 'pending',
      expiresAt: { $gt: now },
      $or: [{ fromId: me.memberId }, { toId: me.memberId }],
    })
      .sort({ createdAt: -1 })
      .lean();
    const otherIds = rows.map((r) => (String(r.fromId) === me.memberId ? r.toId : r.fromId));
    const [profiles, users] = await Promise.all([
      BuddyProfile.find({ memberId: { $in: otherIds } }).lean(),
      User.find({ _id: { $in: otherIds } }, { firstName: 1 }).lean(),
    ]);
    const profileBy = new Map(profiles.map((p) => [String(p.memberId), p]));
    const userBy = new Map(users.map((u) => [String(u._id), u]));
    const received: unknown[] = [];
    const sent: unknown[] = [];
    for (const r of rows) {
      const sentByMe = String(r.fromId) === me.memberId;
      const otherId = String(sentByMe ? r.toId : r.fromId);
      const p = profileBy.get(otherId);
      const u = userBy.get(otherId);
      if (!p || !u) continue;
      (sentByMe ? sent : received).push(
        inviteDto({
          id: String(r._id),
          direction: sentByMe ? 'sent' : 'received',
          member: personDto(otherId, u.firstName),
          usualSlot: p.usualSlot,
          goal: p.goal,
          reasons: reasonDtos(scorePair(me.profile, p).reasons),
          status: r.status,
          createdAt: r.createdAt.toISOString(),
          expiresAt: r.expiresAt.toISOString(),
        }),
      );
    }
    res.json(invitesResponseSchema.parse({ received, sent }));
  });

  router.post('/invites', async (req, res) => {
    const { memberId } = createInviteSchema.parse(req.body);
    const now = clock();
    const me = await requireOptedIn(req.user!.id, now);
    const unavailable = () => conflict('candidate_unavailable', 'That member is not available');
    if (!isValidObjectId(memberId) || memberId === me.memberId) throw unavailable();

    const ranked = await rankFor(me, now, { forInvite: true });
    const candidate = ranked.find((r) => r.member.memberId === memberId) ?? null;
    const [pairInvites, activeMatch, declined, sentLast24h, pendingSent] = await Promise.all([
      BuddyInvite.find({
        pairKey: pairKey(me.memberId, memberId),
        status: 'pending',
        expiresAt: { $gt: now },
      }).lean(),
      BuddyMatch.exists({ pairKey: pairKey(me.memberId, memberId), status: 'active' }),
      BuddyInvite.findOne({ fromId: me.memberId, toId: memberId, status: 'declined' })
        .sort({ respondedAt: -1 })
        .lean(),
      BuddyInvite.countDocuments({
        fromId: me.memberId,
        createdAt: { $gte: new Date(now.getTime() - DAY_MS) },
      }),
      BuddyInvite.countDocuments({
        fromId: me.memberId,
        status: 'pending',
        expiresAt: { $gt: now },
      }),
    ]);
    const same = pairInvites.find((i) => String(i.fromId) === me.memberId);
    const reverse = pairInvites.find((i) => String(i.fromId) === memberId);
    const decision = decideInvite({
      now,
      sentLast24h,
      pendingSent,
      existingPending: same ? 'same' : reverse ? 'reverse' : 'none',
      reverseInviteId: reverse ? String(reverse._id) : null,
      matched: !!activeMatch,
      declinedByTargetAt: declined?.respondedAt ?? null,
      candidate,
    });
    if (decision.kind === 'error') {
      const status = decision.code === 'invite_limit' ? 429 : 409;
      throw new HttpError(status, 'Cannot send that invite', decision.code);
    }
    const target = candidate!.member;

    const ids: string[] = [];
    try {
      if (decision.kind === 'auto_match') {
        const match = await inTransaction(async (session) => {
          const accepted = await BuddyInvite.findOneAndUpdate(
            { _id: decision.reverseInviteId, status: 'pending' },
            { $set: { status: 'accepted', respondedAt: now } },
            { session, returnDocument: 'after' },
          );
          if (!accepted) throw conflict('invite_pending', 'Invite already answered');
          const m = await createMatch(session, accepted, [me.memberId]);
          ids.push(
            ...(await notifier.notify(
              [me.memberId],
              'buddy_match',
              { matchId: m.id, memberId: target.memberId, firstName: target.firstName },
              { session },
            )),
            ...(await notifier.notify(
              [target.memberId],
              'buddy_match',
              { matchId: m.id, memberId: me.memberId, firstName: me.firstName },
              { session },
            )),
          );
          return m;
        });
        await notifier.dispatch(ids);
        res.status(201).json(
          createInviteResponseSchema.parse({
            match: await matchFor(match, me.memberId),
            autoMatched: true,
          }),
        );
        return;
      }

      const invite = await inTransaction(async (session) => {
        // Expired but unswept invites would hold the unique pending slot for this pair.
        await BuddyInvite.updateMany(
          { pairKey: pairKey(me.memberId, memberId), status: 'pending', expiresAt: { $lte: now } },
          { $set: { status: 'expired' } },
          { session },
        );
        const [created] = await BuddyInvite.create(
          [
            {
              fromId: me.memberId,
              toId: memberId,
              pairKey: pairKey(me.memberId, memberId),
              expiresAt: new Date(now.getTime() + INVITE_TTL_DAYS * DAY_MS),
              createdAt: now,
            },
          ],
          { session },
        );
        ids.push(
          ...(await notifier.notify(
            [memberId],
            'buddy_invite',
            { inviteId: created!.id, memberId: me.memberId, firstName: me.firstName },
            { session },
          )),
        );
        return created!;
      });
      await notifier.dispatch(ids);
      res.status(201).json(
        createInviteResponseSchema.parse({
          invite: inviteDto({
            id: invite.id,
            direction: 'sent',
            member: personDto(target.memberId, target.firstName),
            usualSlot: target.profile.usualSlot,
            goal: target.profile.goal,
            reasons: reasonDtos(candidate!.reasons),
            status: 'pending',
            createdAt: invite.createdAt.toISOString(),
            expiresAt: invite.expiresAt.toISOString(),
          }),
        }),
      );
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        throw conflict('invite_pending', 'An invite is already pending');
      }
      throw err;
    }
  });

  const loadInvite = async (id: string | undefined, who: 'toId' | 'fromId', meId: string) => {
    const invite =
      id && isValidObjectId(id) ? await BuddyInvite.findOne({ _id: id, [who]: meId }) : null;
    if (!invite) throw notFound('invite_not_found', 'Invite not found');
    return invite;
  };
  const notPending = () => conflict('invite_not_pending', 'That invite is no longer pending');

  router.post('/invites/:id/accept', async (req, res) => {
    const now = clock();
    const me = await requireOptedIn(req.user!.id, now);
    const invite = await loadInvite(req.params.id, 'toId', me.memberId);
    if (invite.status !== 'pending' || invite.expiresAt <= now) throw notPending();
    const inviterId = String(invite.fromId);
    const ranked = await rankFor(me, now, { forInvite: true });
    if (!ranked.some((r) => r.member.memberId === inviterId)) {
      throw conflict('candidate_unavailable', 'That member is not available');
    }
    const ids: string[] = [];
    try {
      const match = await inTransaction(async (session) => {
        const accepted = await BuddyInvite.findOneAndUpdate(
          { _id: invite._id, toId: me.memberId, status: 'pending', expiresAt: { $gt: now } },
          { $set: { status: 'accepted', respondedAt: now } },
          { session, returnDocument: 'after' },
        );
        if (!accepted) throw notPending();
        const m = await createMatch(session, accepted, [me.memberId]);
        ids.length = 0;
        ids.push(
          ...(await notifier.notify(
            [inviterId],
            'buddy_match',
            { matchId: m.id, memberId: me.memberId, firstName: me.firstName },
            { session },
          )),
        );
        // The accepted invite's notification is no longer actionable.
        await Notification.deleteMany(
          { userId: me.memberId, type: 'buddy_invite', 'payload.inviteId': invite.id },
          { session },
        );
        return m;
      });
      await notifier.dispatch(ids);
      res.json({ match: await matchFor(match, me.memberId) });
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        throw conflict('already_matched', 'You are already matched');
      }
      throw err;
    }
  });

  router.post('/invites/:id/decline', async (req, res) => {
    const now = clock();
    const me = await requireOptedIn(req.user!.id, now);
    const invite = await loadInvite(req.params.id, 'toId', me.memberId);
    await inTransaction(async (session) => {
      const declined = await BuddyInvite.findOneAndUpdate(
        { _id: invite._id, status: 'pending', expiresAt: { $gt: now } },
        { $set: { status: 'declined', respondedAt: now } },
        { session },
      );
      if (!declined) throw notPending();
      await BuddySkip.updateOne(
        { skipperId: me.memberId, skippedId: String(invite.fromId) },
        {
          $set: {
            source: 'decline',
            until: new Date(now.getTime() + DECLINE_COOLDOWN_DAYS * DAY_MS),
          },
          $setOnInsert: { createdAt: now },
        },
        { upsert: true, session },
      );
      await Notification.deleteMany(
        { userId: me.memberId, type: 'buddy_invite', 'payload.inviteId': invite.id },
        { session },
      );
    });
    res.status(204).end();
  });

  router.post('/invites/:id/cancel', async (req, res) => {
    const now = clock();
    const me = await requireOptedIn(req.user!.id, now);
    const invite = await loadInvite(req.params.id, 'fromId', me.memberId);
    await inTransaction(async (session) => {
      const cancelled = await BuddyInvite.findOneAndUpdate(
        { _id: invite._id, status: 'pending' },
        { $set: { status: 'cancelled', cancelReason: 'withdrawn', respondedAt: now } },
        { session },
      );
      if (!cancelled) throw notPending();
      await Notification.deleteMany(
        { userId: String(invite.toId), type: 'buddy_invite', 'payload.inviteId': invite.id },
        { session },
      );
    });
    res.status(204).end();
  });

  router.get('/matches', async (req, res) => {
    const me = await requireOptedIn(req.user!.id, clock());
    const rows = await BuddyMatch.find({
      status: 'active',
      $or: [{ aId: me.memberId }, { bId: me.memberId }],
    })
      .sort({ createdAt: -1 })
      .lean();
    const matches = (await Promise.all(rows.map((m) => matchFor(m, me.memberId)))).filter(Boolean);
    res.json(matchesResponseSchema.parse({ matches }));
  });

  router.post('/matches/:id/seen', async (req, res) => {
    const me = await requireOptedIn(req.user!.id, clock());
    const id = req.params.id;
    const updated =
      id && isValidObjectId(id)
        ? await BuddyMatch.updateOne(
            { _id: id, status: 'active', $or: [{ aId: me.memberId }, { bId: me.memberId }] },
            { $addToSet: { celebratedBy: me.memberId } },
          )
        : null;
    if (!updated || updated.matchedCount === 0)
      throw notFound('match_not_found', 'Match not found');
    res.status(204).end();
  });

  return router;
}
