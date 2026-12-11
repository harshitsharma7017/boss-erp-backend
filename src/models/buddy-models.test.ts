import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeTestDb, connectTestDb } from '../test/helpers';
import { Block } from './block';
import { BuddyInvite, pairKey } from './buddy-invite';
import { BuddyMatch } from './buddy-match';
import { BuddyProfile } from './buddy-profile';
import { BuddySkip } from './buddy-skip';

beforeAll(async () => {
  await connectTestDb();
  await Promise.all(
    [BuddyProfile, BuddySkip, BuddyInvite, BuddyMatch, Block].map((m) => m.syncIndexes()),
  );
});
afterAll(closeTestDb);

const id = () => new Types.ObjectId();

describe('buddy indexes', () => {
  it('one profile per member', async () => {
    const memberId = id();
    const doc = {
      memberId,
      goal: 'strength' as const,
      usualSlot: '06:00',
      workoutType: 'weights' as const,
      level: 'beginner' as const,
      consentAt: new Date(),
      consentVersion: 'buddy-v1',
    };
    await BuddyProfile.create(doc);
    await expect(BuddyProfile.create(doc)).rejects.toMatchObject({ code: 11000 });
  });

  it('one pending invite per pair, free again once decided', async () => {
    const [a, b] = [id(), id()];
    const base = {
      fromId: a,
      toId: b,
      pairKey: pairKey(a.toString(), b.toString()),
      expiresAt: new Date(),
    };
    const first = await BuddyInvite.create(base);
    await expect(BuddyInvite.create({ ...base, fromId: b, toId: a })).rejects.toMatchObject({
      code: 11000,
    });
    await BuddyInvite.updateOne({ _id: first._id }, { status: 'declined' });
    await expect(BuddyInvite.create(base)).resolves.toBeTruthy();
  });

  it('one active match per pair, a new one after it ended', async () => {
    const [a, b] = [id(), id()];
    const base = { aId: a, bId: b, pairKey: pairKey(a.toString(), b.toString()), inviteId: id() };
    const first = await BuddyMatch.create(base);
    await expect(BuddyMatch.create(base)).rejects.toMatchObject({ code: 11000 });
    await BuddyMatch.updateOne({ _id: first._id }, { status: 'ended', endedReason: 'blocked' });
    await expect(BuddyMatch.create(base)).resolves.toBeTruthy();
  });

  it('one skip and one block per ordered pair', async () => {
    const [a, b] = [id(), id()];
    await BuddySkip.create({ skipperId: a, skippedId: b, until: new Date(Date.now() + 1e6) });
    await expect(
      BuddySkip.create({ skipperId: a, skippedId: b, until: new Date(Date.now() + 1e6) }),
    ).rejects.toMatchObject({ code: 11000 });
    await Block.create({ blockerId: a, blockedId: b });
    await expect(Block.create({ blockerId: a, blockedId: b })).rejects.toMatchObject({
      code: 11000,
    });
  });
});
