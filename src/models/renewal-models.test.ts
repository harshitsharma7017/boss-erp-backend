import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, connectTestDb } from '../test/helpers';
import { clearFinance, syncFinanceIndexes } from '../test/finance-helpers';
import { RenewalContact } from './renewal-contact';
import { RenewalReminder } from './renewal-reminder';

beforeAll(async () => {
  await connectTestDb();
  await syncFinanceIndexes();
});
afterAll(closeTestDb);
beforeEach(clearFinance);

const oid = () => new Types.ObjectId();
const at = new Date('2026-12-17T04:00:00Z');
// Rows are built loosely so the tests can pass values the types forbid.
const saveReminder = (o: Record<string, unknown>) => new RenewalReminder(o).save();
const saveContact = (o: Record<string, unknown>) => new RenewalContact(o).save();

describe('renewal_reminders (FIN-11)', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    membershipId: oid(),
    memberId: oid(),
    stage: 'd7',
    status: 'sent',
    message: 'not_configured',
    at,
    ...over,
  });

  it('has a unique (membership, stage) claim: a second insert is a duplicate key', async () => {
    const first = row();
    await saveReminder(first);
    await expect(
      saveReminder({ ...first, status: 'skipped', message: null }),
    ).rejects.toMatchObject({ code: 11000 });
    // Another stage of the same membership, and the same stage of another one, are fine.
    await saveReminder({ ...first, stage: 'd3' });
    await saveReminder(row({ stage: 'd7' }));
    expect(await RenewalReminder.countDocuments()).toBe(3);
  });

  it('claims once under concurrent inserts', async () => {
    const base = row();
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => saveReminder({ ...base })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await RenewalReminder.countDocuments({ membershipId: base.membershipId })).toBe(1);
  });

  it('accepts a claimed row that is not sent yet', async () => {
    const claimed = await saveReminder(row({ status: 'claimed', message: undefined }));
    expect(claimed.notificationId).toBeNull();
    expect(claimed.message).toBeNull();
  });

  it('keeps a skipped row with no notification and no message', async () => {
    const skipped = await saveReminder(row({ status: 'skipped', message: undefined }));
    expect(skipped.notificationId).toBeNull();
    expect(skipped.message).toBeNull();
  });

  it('rejects an unknown stage, status or message state', async () => {
    await expect(saveReminder(row({ stage: 'd1' }))).rejects.toThrow();
    await expect(saveReminder(row({ status: 'pending' }))).rejects.toThrow();
    await expect(saveReminder(row({ message: 'delivered' }))).rejects.toThrow();
  });

  it('has the indexes the sweep and the lists use', async () => {
    const keys = (await RenewalReminder.collection.indexes()).map((i) => JSON.stringify(i.key));
    expect(keys).toContain('{"membershipId":1,"stage":1}');
    expect(keys).toContain('{"memberId":1,"at":-1}');
  });
});

describe('renewal_contacts (FIN-12)', () => {
  it('stores a channel and who tapped it, and nothing personal', async () => {
    const row = await saveContact({
      membershipId: oid(),
      memberId: oid(),
      channel: 'whatsapp',
      by: oid(),
      at,
    });
    expect(Object.keys(row.toObject()).sort()).toEqual(
      ['_id', 'at', 'by', 'channel', 'gymId', 'memberId', 'membershipId'].sort(),
    );
  });

  it('allows several contacts for one membership and rejects an unknown channel', async () => {
    const membershipId = oid();
    const base = { membershipId, memberId: oid(), by: oid(), at };
    await saveContact({ ...base, channel: 'whatsapp' });
    await saveContact({ ...base, channel: 'whatsapp' });
    await saveContact({ ...base, channel: 'sms' });
    expect(await RenewalContact.countDocuments({ membershipId })).toBe(3);
    await expect(saveContact({ ...base, channel: 'email' })).rejects.toThrow();
  });
});
