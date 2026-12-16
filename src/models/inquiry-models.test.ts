import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isOpen, statusFields } from '../domain/inquiries/rules';
import { INQUIRY_STATUSES } from '../contract';
import { followUpDate, seedInquiry, syncInquiryIndexes } from '../test/inquiry-helpers';
import { closeTestDb, connectTestDb } from '../test/helpers';
import { Inquiry } from './inquiry';

beforeAll(async () => {
  await connectTestDb();
  await syncInquiryIndexes();
});
afterAll(closeTestDb);
beforeEach(() => Inquiry.deleteMany({}));

describe('inquiry indexes', () => {
  it('allows one open inquiry per phone and any number of closed ones', async () => {
    const phone = '+919000300001';
    await seedInquiry({ phone });
    await expect(seedInquiry({ phone })).rejects.toMatchObject({ code: 11000 });
    await seedInquiry({ phone, status: 'lost' });
    await seedInquiry({ phone, status: 'lost' });
    await seedInquiry({ phone: null, status: 'enrolled' });
    await seedInquiry({ phone: null, status: 'enrolled' });
    expect(await Inquiry.countDocuments({ phone })).toBe(3);
  });

  it('frees the phone once the open inquiry is closed', async () => {
    const phone = '+919000300002';
    const first = await seedInquiry({ phone });
    await Inquiry.updateOne({ _id: first._id }, { $set: statusFields('lost') });
    await expect(seedInquiry({ phone })).resolves.toBeTruthy();
  });

  it('is idempotent per creator and clientId', async () => {
    const createdBy = new Types.ObjectId();
    const row = await seedInquiry({ createdBy });
    await expect(seedInquiry({ createdBy, clientId: row.clientId })).rejects.toMatchObject({
      code: 11000,
    });
    await expect(seedInquiry({ clientId: row.clientId })).resolves.toBeTruthy();
  });

  it('expires by TTL on purgeAt', async () => {
    const idx = await Inquiry.collection.indexes();
    expect(idx.some((i) => i.expireAfterSeconds === 0 && i.key.purgeAt === 1)).toBe(true);
  });

  it('has the paging indexes', async () => {
    const keys = (await Inquiry.collection.indexes()).map((i) => Object.keys(i.key).join(','));
    expect(keys).toContain('open,followUpOn,_id');
    expect(keys).toContain('open,createdAt,_id');
    expect(keys).toContain('status,closedAt,_id');
  });
});

describe('open invariant', () => {
  it('statusFields keeps open true iff the status is new or follow_up', async () => {
    for (const status of INQUIRY_STATUSES) {
      expect(statusFields(status).open).toBe(isOpen(status));
      const row = await seedInquiry({ status });
      expect(row.open).toBe(status === 'new' || status === 'follow_up');
    }
  });
});

describe('defaults and bounds', () => {
  it('defaults to a new open inquiry with no log and no purge date', async () => {
    const row = await seedInquiry({ followUpOn: followUpDate(1) });
    expect(row).toMatchObject({
      status: 'new',
      open: true,
      notes: '',
      purgeAt: null,
      userId: null,
    });
    expect(row.followUps).toHaveLength(0);
  });

  it('rejects a long name, long notes, an unknown source and more than 100 log entries', async () => {
    await expect(seedInquiry({ name: 'x'.repeat(61) })).rejects.toThrow();
    await expect(seedInquiry({ notes: 'x'.repeat(501) })).rejects.toThrow();
    await expect(seedInquiry({ source: 'tv' })).rejects.toThrow();
    const entry = () => ({
      at: new Date(),
      by: new Types.ObjectId(),
      note: 'called',
      nextFollowUpOn: followUpDate(1),
    });
    await expect(seedInquiry({ followUps: Array.from({ length: 101 }, entry) })).rejects.toThrow();
    await expect(
      seedInquiry({ followUps: Array.from({ length: 100 }, entry) }),
    ).resolves.toBeTruthy();
  });
});
