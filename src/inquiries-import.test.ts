import { pino } from 'pino';
import type request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { INQUIRY_IMPORT_MAX_BYTES, importResultSchema, type ImportResult } from './contract';
import { AuditLog } from './models/audit-log';
import { Inquiry } from './models/inquiry';
import { LeadMonthStat } from './models/lead-month-stat';
import { User } from './models/user';
import { createUser, csrfToken, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import {
  INQUIRY_NOW,
  INQUIRY_TODAY,
  seedInquiry,
  syncInquiryIndexes,
} from './test/inquiry-helpers';
import { metaFixture } from './test/meta-fixtures';

type Agent = ReturnType<typeof request.agent>;
const logLines: string[] = [];
const logger = pino({ level: 'trace' }, { write: (line: string) => void logLines.push(line) });
// The 10 per hour limit has its own test below; this app does not trip over it.
const app = createApp({
  env: testEnv(),
  logger,
  clock: () => INQUIRY_NOW,
  importsPerHour: 1000,
});
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let member: Agent;

const url = (qs = '') => `/api/admin/inquiries/import${qs}`;
const upload = async (agent: Agent, file: Buffer | string, qs = '') => {
  const token = await csrfToken(agent);
  return agent
    .post(url(qs))
    .set('X-CSRF-Token', token)
    .attach('file', Buffer.isBuffer(file) ? file : Buffer.from(file), 'leads.csv');
};
const dry = async (agent: Agent, file: Buffer | string) => {
  const res = await upload(agent, file, '?dryRun=1');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(importResultSchema.safeParse(res.body).success).toBe(true);
  return res.body as ImportResult;
};
const commit = async (agent: Agent, file: Buffer | string) => {
  const res = await upload(agent, file);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(importResultSchema.safeParse(res.body).success).toBe(true);
  return res.body as ImportResult;
};
const stats = async () =>
  (await LeadMonthStat.find({}).sort({ month: 1, campaignKey: 1 }).lean()).map((s) => [
    s.month,
    s.source,
    s.campaignKey,
    s.created,
    s.enrolled,
  ]);
const rowsCsv = (n: number) =>
  'full_name,phone_number\n' +
  Array.from({ length: n }, (_, i) => `Lead ${i},9${String(7_000_000 + i).padStart(9, '0')}`).join(
    '\n',
  );
const ADS = metaFixture('ads-manager-snake.csv');

beforeAll(async () => {
  await connectTestDb();
  await syncInquiryIndexes();
  await LeadMonthStat.syncIndexes();
  await User.syncIndexes();
  await createUser('owner');
  await createUser('admin');
  await createUser('trainer');
  await createUser('member');
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  logLines.length = 0;
  await Inquiry.deleteMany({});
  await User.deleteMany({ email: 'existing.member@boss.test' });
  await LeadMonthStat.deleteMany({});
  await AuditLog.deleteMany({});
});
afterEach(() => vi.restoreAllMocks());

describe('POST /admin/inquiries/import: dry run (ANA-08)', () => {
  it('reports what would happen and writes nothing', async () => {
    const r = await dry(admin, ADS);
    expect(r).toEqual({
      dryRun: true,
      total: 7,
      created: 3,
      duplicates: { externalLeadId: 0, openInquiry: 0, member: 0, suppressed: 0 },
      invalid: [
        { row: 4, reason: 'bad_phone' },
        { row: 5, reason: 'no_name' },
        { row: 6, reason: 'bad_email' },
        { row: 7, reason: 'duplicate_in_file' },
      ],
      missingColumns: [],
    });
    expect(await Inquiry.countDocuments()).toBe(0);
    expect(await LeadMonthStat.countDocuments()).toBe(0);
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  it('gives the same numbers as the commit that follows it', async () => {
    const d = await dry(owner, ADS);
    const c = await commit(owner, ADS);
    expect({ ...c, dryRun: true }).toEqual(d);
  });

  it('accepts exactly 500 lead rows and refuses 501 (400 csv_too_large)', async () => {
    expect((await dry(admin, rowsCsv(500))).created).toBe(500);
    const res = await upload(admin, rowsCsv(501), '?dryRun=1');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'csv_too_large', limit: 'rows', max: 500 });
    expect(await Inquiry.countDocuments()).toBe(0);
  });

  it('reports missing columns on a dry run (200) and refuses the commit (400 missing_columns)', async () => {
    const file = metaFixture('missing-phone.csv');
    const r = await dry(admin, file);
    expect(r).toMatchObject({ created: 0, total: 1, missingColumns: ['phone'] });
    const res = await upload(admin, file);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'missing_columns', missingColumns: ['phone'] });
    expect(await Inquiry.countDocuments()).toBe(0);
  });
});

describe('POST /admin/inquiries/import: commit (ANA-08, ANA-09)', () => {
  it('creates meta_ads inquiries due today, with campaign, lead id and the lead time Meta gave', async () => {
    const r = await commit(admin, ADS);
    expect(r).toMatchObject({ dryRun: false, total: 7, created: 3 });
    const rows = await Inquiry.find({}).sort({ phone: 1 }).lean();
    expect(
      rows.map((x) => [
        x.name,
        x.phone,
        x.email,
        x.source,
        x.campaign,
        x.campaignKey,
        x.externalLeadId,
        x.status,
        x.open,
        x.followUpOn!.toISOString().slice(0, 10),
        x.createdAt.toISOString(),
      ]),
    ).toEqual([
      [
        'Ananya Rao',
        '+919000500001',
        'ananya@example.test',
        'meta_ads',
        'New Year Transformation',
        'new year transformation',
        '100000000000001',
        'new',
        true,
        INQUIRY_TODAY,
        '2026-12-10T03:45:30.000Z',
      ],
      [
        'Rao, Karan',
        '+919000500002',
        'karan@example.test',
        'meta_ads',
        'New Year Transformation',
        'new year transformation',
        '100000000000002',
        'new',
        true,
        INQUIRY_TODAY,
        '2026-12-10T03:45:30.000Z',
      ],
      [
        'Meera Shah',
        '+919000500008',
        null,
        'meta_ads',
        'Pilates Launch',
        'pilates launch',
        '100000000000007',
        'new',
        true,
        INQUIRY_TODAY,
        '2026-12-12T03:00:00.000Z',
      ],
    ]);
    // They land in the Due tab of the lead list (follow-up today), for admin and owner alike.
    const due = await admin.get('/api/admin/inquiries?view=due');
    expect(due.body.inquiries.map((i: { name: string }) => i.name).sort()).toEqual([
      'Ananya Rao',
      'Meera Shah',
      'Rao, Karan',
    ]);
    expect(due.body.inquiries[0]).toMatchObject({ source: 'meta_ads', due: 'today' });
    expect((await owner.get('/api/admin/inquiries/due-count')).body.count).toBe(3);
  });

  it('counts each created lead in its month, source and campaign (and nothing for skipped rows)', async () => {
    await commit(admin, ADS);
    expect(await stats()).toEqual([
      ['2026-12', 'meta_ads', 'new year transformation', 2, 0],
      ['2026-12', 'meta_ads', 'pilates launch', 1, 0],
    ]);
  });

  it('puts a lead in the month Meta says it came in, never in the future', async () => {
    const file = [
      'full_name,phone_number,created_time',
      'Old Lead,9000600001,2026-10-30T23:00:00+0530',
      'Edge Lead,9000600002,2026-10-31T19:00:00+00:00', // 2026-11-01 00:30 IST
      'Future Lead,9000600003,2030-01-01T00:00:00+0530',
      'No Time,9000600004,',
    ].join('\n');
    await commit(admin, file);
    expect(await stats()).toEqual([
      ['2026-10', 'meta_ads', '', 1, 0],
      ['2026-11', 'meta_ads', '', 1, 0],
      ['2026-12', 'meta_ads', '', 2, 0],
    ]);
    const future = await Inquiry.findOne({ name: 'Future Lead' }).lean();
    expect(future!.createdAt.toISOString()).toBe(INQUIRY_NOW.toISOString());
  });

  it('writes one audit row with the count and nothing else', async () => {
    await commit(admin, ADS);
    const rows = await AuditLog.find({ action: 'inquiry.import' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toEqual({ count: 3 });
    expect(JSON.stringify(rows[0])).not.toMatch(/Ananya|9000500|example|Transformation/);
    // No audit row for an import that created nothing.
    await commit(admin, ADS);
    expect(await AuditLog.countDocuments({ action: 'inquiry.import' })).toBe(1);
  });

  it('is idempotent: uploading the same file again creates nothing, whatever the lead ids', async () => {
    await commit(admin, ADS);
    const again = await commit(owner, ADS);
    expect(again).toMatchObject({ created: 0, total: 7 });
    expect(again.duplicates.externalLeadId).toBe(3);
    expect(await Inquiry.countDocuments()).toBe(3);
    expect(await stats()).toEqual([
      ['2026-12', 'meta_ads', 'new year transformation', 2, 0],
      ['2026-12', 'meta_ads', 'pilates launch', 1, 0],
    ]);
    // A file with no lead ids is caught by the open inquiry with that mobile.
    const noIds = metaFixture('semicolon-first-last.csv');
    expect((await commit(admin, noIds)).created).toBe(3);
    const second = await commit(admin, noIds);
    expect(second).toMatchObject({ created: 0, duplicates: { openInquiry: 3 } });
    expect(await Inquiry.countDocuments()).toBe(6);
  });

  it('skips a lead whose lead id is already an inquiry even after it was closed', async () => {
    await commit(admin, ADS);
    await Inquiry.updateMany({}, { $set: { status: 'lost', open: false, followUpOn: null } });
    const again = await commit(admin, ADS);
    expect(again).toMatchObject({ created: 0 });
    expect(again.duplicates.externalLeadId).toBe(3);
  });

  it('skips a mobile that already has an open inquiry or belongs to a member, but not a closed inquiry', async () => {
    await seedInquiry({ phone: '+919000500001', source: 'walk_in' });
    await seedInquiry({ phone: '+919000500002', source: 'walk_in', status: 'lost' });
    await User.create({
      role: 'member',
      firstName: 'Existing',
      email: 'existing.member@boss.test',
      passwordHash: 'x',
      phone: '+919000500008',
      gender: 'other',
      status: 'active',
    });
    const r = await commit(admin, ADS);
    expect(r).toMatchObject({
      created: 1,
      duplicates: { openInquiry: 1, member: 1, externalLeadId: 0 },
    });
    expect(r.total).toBe(r.created + 1 + 1 + r.invalid.length);
    const imported = await Inquiry.findOne({ source: 'meta_ads' }).lean();
    expect(imported!.phone).toBe('+919000500002');
  });

  it('reports a failing row by its number and still imports the others', async () => {
    const real = Inquiry.create.bind(Inquiry);
    let calls = 0;
    vi.spyOn(Inquiry, 'create').mockImplementation(((...args: unknown[]) =>
      ++calls === 1
        ? Promise.reject(new Error('disk on fire +919000500001 Ananya'))
        : (real as (...a: unknown[]) => unknown)(...args)) as never);
    const r = await commit(admin, ADS);
    expect(r.created).toBe(2);
    expect(r.invalid).toContainEqual({ row: 2, reason: 'save_failed' });
    expect(r.invalid.map((i) => i.row)).toEqual([2, 4, 5, 6, 7]);
    expect(await Inquiry.countDocuments()).toBe(2);
    // The failed row left no counter behind.
    expect(await stats()).toEqual([
      ['2026-12', 'meta_ads', 'new year transformation', 1, 0],
      ['2026-12', 'meta_ads', 'pilates launch', 1, 0],
    ]);
    // Nothing from the row (not even inside the error text) reaches the logs.
    expect(logLines.join('\n')).not.toMatch(/Ananya|9000500|disk on fire/);
  });

  it('a failed lead counter drops that lead only', async () => {
    vi.spyOn(LeadMonthStat, 'updateOne').mockRejectedValueOnce(new Error('counter down'));
    const r = await commit(admin, ADS);
    expect(r.created).toBe(2);
    expect(r.invalid[0]).toEqual({ row: 2, reason: 'save_failed' });
    expect(await Inquiry.countDocuments()).toBe(2);
    expect(await Inquiry.countDocuments({ phone: '+919000500001' })).toBe(0);
  });
});

describe('Meta export variants import end to end (a fixture each)', () => {
  it.each([
    ['ads-manager-snake.csv', 3],
    ['leads-center-title.csv', 3],
    ['utf16-tab.csv', 3],
    ['semicolon-first-last.csv', 3],
  ])('%s', async (file, created) => {
    const r = await commit(admin, metaFixture(file));
    expect(r.created).toBe(created);
    expect(r.missingColumns).toEqual([]);
    const rows = await Inquiry.find({ source: 'meta_ads' }).lean();
    expect(rows).toHaveLength(created);
    for (const row of rows) {
      expect(row.phone).toMatch(/^\+91[6-9]\d{9}$/);
      expect(row.open).toBe(true);
    }
  });
});

describe('the file is untrusted', () => {
  it('never evaluates, stores or echoes a formula: leading = + - @ are stripped from what is saved', async () => {
    const res = await upload(admin, metaFixture('formulas.csv'));
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/HYPERLINK|evil|cmd|SUM|Priya|Karan|Tara/);
    const rows = await Inquiry.find({}).lean();
    expect(rows).toHaveLength(5);
    for (const r of rows) {
      expect(r.name).not.toMatch(/^[=+\-@]/);
      expect(r.campaign ?? '').not.toMatch(/^[=+\-@]/);
      expect(r.externalLeadId ?? 'x').not.toMatch(/^[=+\-@]/);
    }
    expect(rows.map((r) => r.name).sort()).toContain('Priya Mehta');
    expect(rows.find((r) => r.externalLeadId === null)?.name).toBe('Safe Name');
  });

  it('echoes no cell text for any rejected row, and logs no row contents', async () => {
    const file = [
      'full_name,phone_number,email',
      'Secret Person,+14155550100,',
      ',9000600010,',
      'Another Secret,9000600011,bad-email-secret',
    ].join('\n');
    const res = await upload(admin, file);
    expect(res.status).toBe(200);
    expect(res.body.invalid).toEqual([
      { row: 2, reason: 'bad_phone' },
      { row: 3, reason: 'no_name' },
      { row: 4, reason: 'bad_email' },
    ]);
    expect(JSON.stringify(res.body)).not.toMatch(/Secret|9000600|14155550100|bad-email/);
    expect(logLines.join('\n')).not.toMatch(/Secret|9000600|14155550100|bad-email/);
  });

  it('logs nothing of a good import either (names, phones, emails)', async () => {
    await commit(admin, ADS);
    await dry(admin, ADS);
    expect(logLines.join('\n')).not.toMatch(/Ananya|Karan|Meera|9000500|example\.test/);
  });

  it('refuses a zip (an .xlsx), a pdf and binary data with 415 not_csv', async () => {
    const zip = await upload(admin, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]));
    expect([zip.status, zip.body.error.code]).toEqual([415, 'not_csv']);
    const pdf = await upload(admin, Buffer.from('%PDF-1.7\n1 0 obj'));
    expect(pdf.status).toBe(415);
    const bin = await upload(admin, Buffer.from([0x61, 0x62, 0x00, 0x63, 0x0a, 0x64]));
    expect(bin.status).toBe(415);
  });

  it('refuses an unclosed quote (400 csv_malformed) and an empty file', async () => {
    const bad = await upload(admin, 'full_name,phone_number\n"Open,9000600020\n');
    expect([bad.status, bad.body.error.code]).toEqual([400, 'csv_malformed']);
    const empty = await upload(admin, '\n\n');
    expect([empty.status, empty.body.error.code]).toEqual([400, 'csv_malformed']);
    expect(await Inquiry.countDocuments()).toBe(0);
  });

  it('limits the file to 1 MiB: 400 csv_too_large for bytes, and exactly 1 MiB passes the size check', async () => {
    const big = Buffer.alloc(INQUIRY_IMPORT_MAX_BYTES + 1, 'a');
    const res = await upload(admin, big, '?dryRun=1');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'csv_too_large', limit: 'bytes' });

    const header = 'full_name,phone_number\nPadded Name,9000600030\n';
    const exact = Buffer.concat([
      Buffer.from(header),
      Buffer.alloc(INQUIRY_IMPORT_MAX_BYTES - header.length, ' '),
    ]);
    expect(exact.length).toBe(INQUIRY_IMPORT_MAX_BYTES);
    expect((await upload(admin, exact, '?dryRun=1')).status).toBe(200);
  });

  it('needs a file', async () => {
    const token = await csrfToken(admin);
    const res = await admin.post(url()).set('X-CSRF-Token', token).send({});
    expect([res.status, res.body.error.code]).toEqual([400, 'missing_file']);
  });

  it('keeps the file out of the database: no collection holds the raw rows', async () => {
    await commit(admin, ADS);
    const audit = JSON.stringify(await AuditLog.find({}).lean());
    expect(audit).not.toMatch(/Ananya|9000500|example/);
  });
});

describe('who may import', () => {
  it('owner and admin may; trainer, member and anonymous may not', async () => {
    expect((await upload(owner, ADS, '?dryRun=1')).status).toBe(200);
    expect((await upload(admin, ADS, '?dryRun=1')).status).toBe(200);
    expect((await upload(trainer, ADS, '?dryRun=1')).status).toBe(403);
    expect((await upload(member, ADS, '?dryRun=1')).status).toBe(403);
    const { default: supertest } = await import('supertest');
    const anon = supertest.agent(app);
    expect((await upload(anon, ADS, '?dryRun=1')).status).toBe(401);
  });

  it('refuses a write without the CSRF token', async () => {
    const res = await admin.post(url()).attach('file', ADS, 'leads.csv');
    expect([res.status, res.body.error.code]).toEqual([403, 'csrf']);
  });

  it('limits real imports to 10 per hour per user; dry runs are not counted', async () => {
    const limited = createApp({ env: testEnv(), clock: () => INQUIRY_NOW });
    const agent = await loginAs(limited, 'owner');
    for (let i = 0; i < 12; i++) expect((await upload(agent, ADS, '?dryRun=1')).status).toBe(200);
    for (let i = 0; i < 10; i++) expect((await upload(agent, ADS)).status).toBe(200);
    const eleventh = await upload(agent, ADS);
    expect([eleventh.status, eleventh.body.error.code]).toEqual([429, 'rate_limited']);
    // Another person is not affected.
    const other = await loginAs(limited, 'admin');
    expect((await upload(other, ADS)).status).toBe(200);
  });
});

describe('the import never leaves the unique indexes in doubt', () => {
  it('two uploads of one file at once create each lead once', async () => {
    const [a, b] = await Promise.all([upload(admin, ADS), upload(owner, ADS)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await Inquiry.countDocuments()).toBe(3);
    const made = (a.body as ImportResult).created + (b.body as ImportResult).created;
    expect(made).toBe(3);
  });
});
