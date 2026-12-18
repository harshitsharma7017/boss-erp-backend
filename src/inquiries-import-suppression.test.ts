import { pino } from 'pino';
import type request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { createApp } from './app';
import { importResultSchema, type ImportResult } from './contract';
import { addDays } from './domain/roster-rules';
import { AuditLog } from './models/audit-log';
import { Inquiry } from './models/inquiry';
import { LeadMonthStat } from './models/lead-month-stat';
import { LeadSuppression } from './models/lead-suppression';
import { createUser, csrfToken, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { INQUIRY_NOW, postInquiry, syncInquiryIndexes } from './test/inquiry-helpers';
import { metaFixture } from './test/meta-fixtures';
import { send } from './test/roster-helpers';

/**
 * Regression: an erased (owner-deleted) or purged (lost, 180-day TTL) Meta lead must not come back
 * when an old Meta CSV export is uploaded again.
 */
type Agent = ReturnType<typeof request.agent>;
const logLines: string[] = [];
const logger = pino({ level: 'trace' }, { write: (line: string) => void logLines.push(line) });
let now = INQUIRY_NOW;
const app = createApp({ env: testEnv(), logger, clock: () => now, importsPerHour: 1000 });
let owner: Agent;
let admin: Agent;

const ADS = metaFixture('ads-manager-snake.csv');
// Ananya, Karan and Meera are the three leads ADS creates.
const ANANYA = { phone: '+919000500001', leadId: '100000000000001' };
const MEERA = { phone: '+919000500008', leadId: '100000000000007' };

const upload = async (agent: Agent, file: Buffer | string, qs = '') => {
  const res = await agent
    .post(`/api/admin/inquiries/import${qs}`)
    .set('X-CSRF-Token', await csrfToken(agent))
    .attach('file', Buffer.isBuffer(file) ? file : Buffer.from(file), 'leads.csv');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(importResultSchema.safeParse(res.body).success).toBe(true);
  return res.body as ImportResult;
};
const idOf = async (phone: string) => String((await Inquiry.findOne({ phone }).lean())!._id);
const ownerDelete = async (id: string) =>
  expect((await send(owner, 'delete', `/api/admin/inquiries/${id}`)).status).toBe(204);
const lose = async (agent: Agent, id: string) =>
  expect(
    (await send(agent, 'post', `/api/admin/inquiries/${id}/lose`, { reason: 'price' })).status,
  ).toBe(200);
/** What the TTL monitor does once `purgeAt` has passed (it runs every 60 s in a real mongod). */
const ttlPurge = (at: Date) => Inquiry.deleteMany({ purgeAt: { $lte: at } });
const stats = async () =>
  (await LeadMonthStat.find({}).sort({ month: 1, campaignKey: 1 }).lean()).map((s) => [
    s.month,
    s.campaignKey,
    s.created,
  ]);
const suppressionRows = () =>
  mongoose.connection.collection('lead_suppressions').find({}).toArray();

beforeAll(async () => {
  await connectTestDb();
  await syncInquiryIndexes();
  await LeadMonthStat.syncIndexes();
  await createUser('owner');
  await createUser('admin');
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
});
afterAll(closeTestDb);
afterEach(() => vi.restoreAllMocks());
beforeEach(async () => {
  now = INQUIRY_NOW;
  logLines.length = 0;
  await Inquiry.deleteMany({});
  await LeadMonthStat.deleteMany({});
  await AuditLog.deleteMany({});
  await mongoose.connection.collection('lead_suppressions').deleteMany({});
});

describe('an owner delete (DPDP erasure) is not undone by a re-upload', () => {
  it('the same export does not bring the deleted lead back; dry run and commit agree', async () => {
    expect((await upload(admin, ADS)).created).toBe(3);
    await ownerDelete(await idOf(ANANYA.phone));

    const dry = await upload(admin, ADS, '?dryRun=1');
    const real = await upload(admin, ADS);
    expect(real).toMatchObject({
      created: 0,
      duplicates: { externalLeadId: 2, openInquiry: 0, member: 0, suppressed: 1 },
    });
    expect({ ...real, dryRun: true }).toEqual(dry);
    expect(real.total).toBe(
      real.created +
        real.duplicates.externalLeadId +
        real.duplicates.openInquiry +
        real.duplicates.member +
        real.duplicates.suppressed +
        real.invalid.length,
    );
    expect(await Inquiry.countDocuments({ phone: ANANYA.phone })).toBe(0);
    expect(await Inquiry.countDocuments({ externalLeadId: ANANYA.leadId })).toBe(0);
    // The counters keep the one original lead; the skipped row adds nothing.
    expect(await stats()).toEqual([
      ['2026-12', 'new year transformation', 2],
      ['2026-12', 'pilates launch', 1],
    ]);
  });

  it('an older export with another lead id (or none) for the same mobile does not bring it back', async () => {
    await upload(admin, ADS);
    await ownerDelete(await idOf(ANANYA.phone));
    const older = [
      'id,full_name,phone_number,email',
      'l:99999,Ananya R,+91 90005 00001,ananya@example.test',
      ',Ananya,09000500001,',
    ].join('\n');
    // The two rows share a mobile, so the second is a duplicate in the file.
    const r = await upload(admin, older);
    expect(r).toMatchObject({ created: 0, duplicates: { suppressed: 1 } });
    expect(await Inquiry.countDocuments({ phone: ANANYA.phone })).toBe(0);
  });

  it('also holds for a lead that staff typed in by hand and the owner deleted', async () => {
    const made = await postInquiry(admin, { phone: '+919000700001', name: 'Hand Typed' });
    expect(made.status).toBe(201);
    await ownerDelete(made.body.inquiry.id);
    const r = await upload(admin, 'full_name,phone_number\nHand Typed,9000700001\n');
    expect(r).toMatchObject({ created: 0, duplicates: { suppressed: 1 } });
    expect(await Inquiry.countDocuments({ phone: '+919000700001' })).toBe(0);
    expect(await LeadMonthStat.countDocuments({ source: 'meta_ads' })).toBe(0);
  });

  it('never blocks staff from adding the person again by hand (they came back on their own)', async () => {
    await upload(admin, ADS);
    await ownerDelete(await idOf(ANANYA.phone));
    const again = await postInquiry(admin, { phone: ANANYA.phone, name: 'Ananya Rao' });
    expect(again.status).toBe(201);
  });
});

describe('a lost Meta lead purged after 180 days is not re-created by an old export', () => {
  it('the TTL purge followed by a re-upload creates nothing and counts nothing twice', async () => {
    await upload(admin, ADS);
    await lose(admin, await idOf(MEERA.phone));
    const lost = await Inquiry.findOne({ phone: MEERA.phone }).lean();
    expect(lost!.purgeAt).not.toBeNull();

    now = new Date(addDays(INQUIRY_NOW.toISOString().slice(0, 10), 181) + 'T06:00:00Z');
    expect((await ttlPurge(now)).deletedCount).toBe(1);

    const dry = await upload(admin, ADS, '?dryRun=1');
    const real = await upload(admin, ADS);
    expect(real).toMatchObject({ created: 0, duplicates: { externalLeadId: 2, suppressed: 1 } });
    expect({ ...real, dryRun: true }).toEqual(dry);
    expect(await Inquiry.countDocuments({ externalLeadId: MEERA.leadId })).toBe(0);
    expect(await Inquiry.countDocuments({ phone: MEERA.phone })).toBe(0);
    expect(await stats()).toEqual([
      ['2026-12', 'new year transformation', 2],
      ['2026-12', 'pilates launch', 1],
    ]);
  });

  it('suppresses the lead id only: the same person may still enquire again, by hand or in a new Meta lead', async () => {
    await upload(admin, ADS);
    await lose(admin, await idOf(MEERA.phone));
    now = new Date(addDays(INQUIRY_NOW.toISOString().slice(0, 10), 181) + 'T06:00:00Z');
    await ttlPurge(now);

    const fresh = await upload(
      admin,
      'id,full_name,phone_number,campaign_name\nl:200000000000001,Meera Shah,9000500008,Pilates Launch\n',
    );
    expect(fresh.created).toBe(1);
    await lose(admin, await idOf(MEERA.phone));
    expect(
      (await postInquiry(admin, { phone: MEERA.phone, followUpOn: now.toISOString().slice(0, 10) }))
        .status,
    ).toBe(201);
  });

  it('a lost lead from a walk-in (no Meta lead id) suppresses nothing', async () => {
    const made = await postInquiry(admin, { phone: '+919000700002', name: 'Walk In' });
    await lose(admin, made.body.inquiry.id);
    expect(await suppressionRows()).toHaveLength(0);
  });
});

describe('the suppression list and the import result hold no personal data', () => {
  it('stores keyed digests only, and nothing reaches the response, logs or audit rows', async () => {
    await upload(admin, ADS);
    await ownerDelete(await idOf(ANANYA.phone));
    await lose(admin, await idOf(MEERA.phone));

    const rows = await suppressionRows();
    // Ananya: mobile and lead id. Meera: lead id only.
    expect(rows).toHaveLength(3);
    const stored = JSON.stringify(rows);
    for (const m of ['9000500001', '9000500008', ANANYA.leadId, MEERA.leadId, 'Ananya', 'Meera']) {
      expect(stored).not.toContain(m);
    }
    for (const r of rows) expect(String(r._id)).toMatch(/^[0-9a-f]{64}$/);

    const res = await admin
      .post('/api/admin/inquiries/import')
      .set('X-CSRF-Token', await csrfToken(admin))
      .attach('file', ADS, 'leads.csv');
    // Row numbers appear only for rows that are invalid in the file itself, never for a skipped one.
    expect(res.body.invalid.map((i: { row: number }) => i.row)).toEqual([4, 5, 6, 7]);
    const digests = rows.map((r) => String(r._id));
    const everything = [
      res.text,
      logLines.join('\n'),
      JSON.stringify(await AuditLog.find({}).lean()),
    ].join('\n');
    for (const m of ['9000500001', 'Ananya', 'ananya@', ...digests]) {
      expect(everything).not.toContain(m);
    }
  });
});

describe('the suppression is written in the same transaction as the change', () => {
  it('a failed suppression write leaves a lost Meta lead open (nothing half done)', async () => {
    await upload(admin, ADS);
    const id = await idOf(MEERA.phone);
    vi.spyOn(LeadSuppression, 'bulkWrite').mockRejectedValueOnce(new Error('list down'));
    const res = await send(admin, 'post', `/api/admin/inquiries/${id}/lose`, { reason: 'price' });
    expect(res.status).toBe(500);
    const row = await Inquiry.findById(id).lean();
    expect([row!.status, row!.open, row!.purgeAt]).toEqual(['new', true, null]);
    expect(await AuditLog.countDocuments({ action: 'inquiry.lose' })).toBe(0);
  });

  it('a failed suppression write keeps the inquiry (the owner can retry the delete)', async () => {
    await upload(admin, ADS);
    const id = await idOf(ANANYA.phone);
    vi.spyOn(LeadSuppression, 'bulkWrite').mockRejectedValueOnce(new Error('list down'));
    expect((await send(owner, 'delete', `/api/admin/inquiries/${id}`)).status).toBe(500);
    expect(await Inquiry.countDocuments({ _id: id })).toBe(1);
    await ownerDelete(id);
    expect(await suppressionRows()).toHaveLength(2);
  });

  it('deleting twice or losing after a delete-and-reimport never duplicates a digest', async () => {
    await upload(admin, ADS);
    await lose(admin, await idOf(MEERA.phone));
    await ownerDelete(await idOf(MEERA.phone));
    // Meera: the lead id once (lose and delete share it) plus the mobile from the delete.
    expect(await suppressionRows()).toHaveLength(2);
  });
});
