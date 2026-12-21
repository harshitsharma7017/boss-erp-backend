import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import { leadSuppressionKey, suppressionDigest } from '../../lib/lead-suppression';
import { SYSTEM_ACTORS } from '../../domain/inquiries/system-actors';
import { AuditLog } from '../../models/audit-log';
import { Inquiry } from '../../models/inquiry';
import { LeadMonthStat } from '../../models/lead-month-stat';
import { LeadSuppression } from '../../models/lead-suppression';
import { User } from '../../models/user';
import { createUser } from '../../test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from '../../test/helpers';
import { INQUIRY_NOW, seedInquiry, syncInquiryIndexes } from '../../test/inquiry-helpers';
import { inquiryDto } from './dto';
import { createSystemInquiry } from './system-create';

const KEY = leadSuppressionKey(testEnv().SCAN_QR_SECRET);
const PHONE = '+919000770001';
const input = (phone = PHONE) => ({ name: 'Asha Verma', phone, notes: 'evening batch' });

beforeAll(async () => {
  await connectTestDb();
  await syncInquiryIndexes();
  await LeadMonthStat.syncIndexes();
});
afterAll(closeTestDb);
beforeEach(async () => {
  await Promise.all([
    Inquiry.deleteMany({}),
    LeadMonthStat.deleteMany({}),
    LeadSuppression.deleteMany({}),
    AuditLog.deleteMany({}),
    User.deleteMany({}),
  ]);
});

describe('createSystemInquiry', () => {
  it('creates a due-today inquiry as the system actor, with a counter and a sparse audit row', async () => {
    const consent = { version: 'site-enquiry-v1', at: INQUIRY_NOW };
    const r = await createSystemInquiry('website', { ...input(), consent }, INQUIRY_NOW, KEY);
    expect(r.result).toBe('created');
    const row = (await Inquiry.findById(r.inquiryId).lean())!;
    expect(row).toMatchObject({ source: 'website', origin: 'website', status: 'new', open: true });
    expect(row.followUpOn!.toISOString()).toBe('2026-12-16T00:00:00.000Z');
    expect(String(row.createdBy)).toBe(String(SYSTEM_ACTORS.website));
    expect(row.consent!.version).toBe('site-enquiry-v1');
    expect((await LeadMonthStat.findOne({}).lean())!.created).toBe(1);
    const audit = await AuditLog.find({ action: 'inquiry.create' }).lean();
    expect(audit).toHaveLength(1);
    expect(audit[0]!.after).toEqual({ source: 'website', origin: 'website' });
    expect(JSON.stringify(audit)).not.toContain('Asha');
    expect(JSON.stringify(audit)).not.toContain('9000770001');
  });

  it('shows the system actor by name in the detail', async () => {
    const web = await createSystemInquiry('website', input(), INQUIRY_NOW, KEY);
    const call = await createSystemInquiry('ai_call', input('+919000770002'), INQUIRY_NOW, KEY);
    const dto = async (id: string | null) =>
      inquiryDto((await Inquiry.findById(id).lean())!, '2026-12-16');
    expect((await dto(web.inquiryId)).createdBy.firstName).toBe('Website');
    expect((await dto(call.inquiryId)).createdBy.firstName).toBe('AI receptionist');
  });

  it('writes nothing when the mobile is suppressed', async () => {
    await LeadSuppression.create({
      _id: suppressionDigest(KEY, 'phone', PHONE),
      at: INQUIRY_NOW,
    });
    const r = await createSystemInquiry('website', input(), INQUIRY_NOW, KEY);
    expect(r).toEqual({ result: 'suppressed', inquiryId: null });
    expect(await Inquiry.countDocuments()).toBe(0);
    expect(await LeadMonthStat.countDocuments()).toBe(0);
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  it('writes nothing when a member has the mobile', async () => {
    await createUser('member', { phone: PHONE });
    const r = await createSystemInquiry('ai_call', input(), INQUIRY_NOW, KEY);
    expect(r).toEqual({ result: 'member', inquiryId: null });
    expect(await Inquiry.countDocuments()).toBe(0);
  });

  it('adds a fixed-text follow-up to an open inquiry and moves a later date up to today', async () => {
    const open = await seedInquiry(
      { phone: PHONE, followUpOn: new Date('2026-12-30T00:00:00Z') },
      INQUIRY_NOW,
    );
    const r = await createSystemInquiry('website', input(), INQUIRY_NOW, KEY);
    expect(r).toEqual({ result: 'open_inquiry', inquiryId: String(open._id) });
    const row = (await Inquiry.findById(open._id).lean())!;
    expect(row.status).toBe('new');
    expect(row.followUpOn!.toISOString()).toBe('2026-12-16T00:00:00.000Z');
    expect(row.followUps).toHaveLength(1);
    expect(row.followUps[0]!.note).toBe('Enquired again on the website');
    expect(String(row.followUps[0]!.by)).toBe(String(SYSTEM_ACTORS.website));
    expect(await Inquiry.countDocuments()).toBe(1);
  });

  it('keeps an overdue follow-up date and uses the AI wording for calls', async () => {
    const open = await seedInquiry(
      { phone: PHONE, followUpOn: new Date('2026-12-10T00:00:00Z') },
      INQUIRY_NOW,
    );
    await createSystemInquiry('ai_call', input(), INQUIRY_NOW, KEY);
    const row = (await Inquiry.findById(open._id).lean())!;
    expect(row.followUpOn!.toISOString()).toBe('2026-12-10T00:00:00.000Z');
    expect(row.followUps[0]!.note).toBe('Called again (AI receptionist)');
  });

  it('stops adding notes at 100 follow-ups but still answers open_inquiry', async () => {
    const full = Array.from({ length: 100 }, () => ({
      at: INQUIRY_NOW,
      by: new Types.ObjectId(),
      note: 'x',
      nextFollowUpOn: new Date('2026-12-30T00:00:00Z'),
    }));
    const open = await seedInquiry({ phone: PHONE, followUps: full }, INQUIRY_NOW);
    const r = await createSystemInquiry('website', input(), INQUIRY_NOW, KEY);
    expect(r.result).toBe('open_inquiry');
    expect((await Inquiry.findById(open._id).lean())!.followUps).toHaveLength(100);
  });

  it('turns a duplicate-key race into open_inquiry', async () => {
    const [a, b] = await Promise.all([
      createSystemInquiry('website', input(), INQUIRY_NOW, KEY),
      createSystemInquiry('website', input(), INQUIRY_NOW, KEY),
    ]);
    expect([a.result, b.result].sort()).toEqual(['created', 'open_inquiry']);
    expect(await Inquiry.countDocuments()).toBe(1);
  });

  it('re-throws any failure as a plain error that holds no phone and no cause', async () => {
    const spy = vi
      .spyOn(Inquiry, 'create')
      .mockRejectedValueOnce(new Error(`E11000 duplicate key { phone: "${PHONE}" }`));
    const err = await createSystemInquiry('website', input(), INQUIRY_NOW, KEY).then(
      () => null,
      (e: Error) => e,
    );
    spy.mockRestore();
    expect(err!.message).toBe('system inquiry failed');
    expect(err!.cause).toBeUndefined();
    expect(String(err!.stack)).not.toContain('9000770001');
    expect(await LeadMonthStat.countDocuments()).toBe(0);
  });
});
