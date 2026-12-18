import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import type request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { AuditLog } from './models/audit-log';
import { Inquiry } from './models/inquiry';
import { LeadMonthStat } from './models/lead-month-stat';
import { User } from './models/user';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import {
  INQUIRY_NOW,
  nextPhone,
  postInquiry,
  seedInquiry,
  syncInquiryIndexes,
} from './test/inquiry-helpers';
import { send } from './test/roster-helpers';
import { purgeAtFor } from './domain/inquiries/rules';
import { rebuildLeadStats } from './services/leads/lead-stats';

type Agent = ReturnType<typeof request.agent>;
const app = createApp({ env: testEnv(), clock: () => INQUIRY_NOW });
let owner: Agent;
let admin: Agent;
const base = '/api/admin/inquiries';
const MONTH = '2026-12'; // INQUIRY_NOW is 11:30 IST on 2026-12-16

const stats = async () =>
  (await LeadMonthStat.find({}).sort({ month: 1, source: 1, campaignKey: 1 }).lean()).map((s) => ({
    month: s.month,
    source: s.source,
    campaignKey: s.campaignKey,
    created: s.created,
    enrolled: s.enrolled,
  }));
const enrollBody = (over: Record<string, unknown> = {}) => ({
  email: `lead${randomUUID().slice(0, 8)}@example.com`,
  firstName: 'Ananya',
  phone: nextPhone(),
  gender: 'female',
  dateOfBirth: '1998-03-02',
  ...over,
});

beforeAll(async () => {
  await connectTestDb();
  await syncInquiryIndexes();
  await LeadMonthStat.syncIndexes();
  await User.syncIndexes();
  await createUser('owner');
  await createUser('admin');
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
});
afterAll(closeTestDb);
beforeEach(async () => {
  await Inquiry.deleteMany({});
  await LeadMonthStat.deleteMany({});
  await AuditLog.deleteMany({});
  await User.deleteMany({
    email: { $nin: ['owner', 'admin'].map((r) => `${r}@boss.test`) },
  });
});
afterEach(() => vi.restoreAllMocks());

describe('Meta ads source and campaign on inquiries (ANA-07)', () => {
  it('creates a meta_ads inquiry with a campaign and shows it everywhere an inquiry is shown', async () => {
    const res = await postInquiry(admin, {
      source: 'meta_ads',
      campaign: '  New Year Transformation ',
    });
    expect(res.status).toBe(201);
    expect(res.body.inquiry).toMatchObject({
      source: 'meta_ads',
      campaign: 'New Year Transformation',
    });
    const row = await Inquiry.findById(res.body.inquiry.id).lean();
    expect(row).toMatchObject({ campaignKey: 'new year transformation', externalLeadId: null });
    const list = await admin.get(`${base}?view=open`);
    expect(list.body.inquiries[0]).toMatchObject({
      source: 'meta_ads',
      campaign: 'New Year Transformation',
    });
  });

  it('a Meta ads inquiry needs no campaign; every other source has none', async () => {
    const meta = await postInquiry(admin, { source: 'meta_ads' });
    expect(meta.body.inquiry.campaign).toBeNull();
    const walk = await postInquiry(admin, { source: 'walk_in' });
    expect(walk.body.inquiry.campaign).toBeNull();
  });

  it('rejects a campaign on any other source', async () => {
    const res = await postInquiry(admin, { source: 'walk_in', campaign: 'New Year' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(await Inquiry.countDocuments()).toBe(0);
  });

  it('patches the campaign, clears it with null, and refuses it on a non-Meta source', async () => {
    const id = (await postInquiry(admin, { source: 'meta_ads' })).body.inquiry.id as string;
    const set = await send(admin, 'patch', `${base}/${id}`, { campaign: 'Pilates Launch' });
    expect(set.status).toBe(200);
    expect(set.body.inquiry.campaign).toBe('Pilates Launch');
    const clear = await send(admin, 'patch', `${base}/${id}`, { campaign: null });
    expect(clear.body.inquiry.campaign).toBeNull();

    const walk = (await postInquiry(admin, { source: 'walk_in' })).body.inquiry.id as string;
    const bad = await send(admin, 'patch', `${base}/${walk}`, { campaign: 'x' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('campaign_not_allowed');
    const both = await send(admin, 'patch', `${base}/${walk}`, {
      source: 'meta_ads',
      campaign: 'x',
    });
    expect(both.body.inquiry).toMatchObject({ source: 'meta_ads', campaign: 'x' });
  });

  it('leaving Meta ads clears the campaign', async () => {
    const id = (await postInquiry(admin, { source: 'meta_ads', campaign: 'New Year' })).body.inquiry
      .id as string;
    const res = await send(admin, 'patch', `${base}/${id}`, { source: 'phone' });
    expect(res.body.inquiry).toMatchObject({ source: 'phone', campaign: null });
  });

  it('audits the changed field names, never the campaign', async () => {
    const id = (await postInquiry(admin, { source: 'meta_ads', campaign: 'Secret Campaign' })).body
      .inquiry.id as string;
    await send(admin, 'patch', `${base}/${id}`, { campaign: 'Another Secret' });
    const rows = await AuditLog.find({ entityId: new Types.ObjectId(id) }).lean();
    expect(JSON.stringify(rows)).not.toMatch(/Secret/);
    expect(rows.find((r) => r.action === 'inquiry.update')?.after).toEqual({
      changed: ['campaign'],
    });
  });

  it('lets a lead id be imported once: a second inquiry with the same externalLeadId is refused by the index', async () => {
    await seedInquiry({ source: 'meta_ads', externalLeadId: '123' });
    await expect(seedInquiry({ source: 'meta_ads', externalLeadId: '123' })).rejects.toMatchObject({
      code: 11000,
    });
    await seedInquiry({ source: 'meta_ads', externalLeadId: null });
    await seedInquiry({ source: 'meta_ads', externalLeadId: null });
    // Closed ones keep the id too.
    await expect(
      seedInquiry({ source: 'meta_ads', externalLeadId: '123', status: 'lost' }),
    ).rejects.toMatchObject({ code: 11000 });
  });
});

describe('lead_month_stats bumps (ANA-10)', () => {
  it('counts a created inquiry once, by IST month, source and campaign key', async () => {
    await postInquiry(admin, { source: 'walk_in' });
    await postInquiry(admin, { source: 'walk_in' });
    await postInquiry(admin, { source: 'meta_ads', campaign: 'New Year Transformation' });
    await postInquiry(admin, { source: 'meta_ads', campaign: ' new year  TRANSFORMATION ' });
    await postInquiry(admin, { source: 'meta_ads', campaign: 'Pilates Launch' });
    await postInquiry(admin, { source: 'meta_ads' });
    expect(await stats()).toEqual([
      { month: MONTH, source: 'meta_ads', campaignKey: '', created: 1, enrolled: 0 },
      {
        month: MONTH,
        source: 'meta_ads',
        campaignKey: 'new year transformation',
        created: 2,
        enrolled: 0,
      },
      { month: MONTH, source: 'meta_ads', campaignKey: 'pilates launch', created: 1, enrolled: 0 },
      { month: MONTH, source: 'walk_in', campaignKey: '', created: 2, enrolled: 0 },
    ]);
  });

  it('a replayed create (same clientId) counts once, and a refused duplicate counts nothing', async () => {
    const body = { clientId: randomUUID(), phone: nextPhone() };
    await postInquiry(admin, body);
    expect((await postInquiry(admin, body)).status).toBe(200);
    expect((await postInquiry(admin, { phone: body.phone })).status).toBe(409);
    expect((await stats())[0]!.created).toBe(1);
  });

  it('stamps createdAt with the injected clock, so the month never depends on the real date', async () => {
    const id = (await postInquiry(admin)).body.inquiry.id as string;
    const row = await Inquiry.findById(id).lean();
    expect(row!.createdAt.toISOString()).toBe(INQUIRY_NOW.toISOString());
  });

  it('counts the IST month, not the UTC one (2026-12-31 20:00Z is already January in IST)', async () => {
    const edge = new Date('2026-12-31T20:00:00Z');
    const edgeApp = createApp({ env: testEnv(), clock: () => edge });
    const agent = await loginAs(edgeApp, 'admin');
    await send(agent, 'post', base, {
      clientId: randomUUID(),
      name: 'Edge',
      phone: nextPhone(),
      source: 'walk_in',
      followUpOn: '2027-01-02',
    });
    expect((await stats()).map((s) => s.month)).toEqual(['2027-01']);
  });

  it('counts an enrolment and a link against the lead creation month, once each', async () => {
    const a = (await postInquiry(admin, { source: 'meta_ads', campaign: 'New Year' })).body.inquiry
      .id;
    const b = (await postInquiry(admin, { source: 'meta_ads', campaign: 'New Year' })).body.inquiry
      .id;
    const member = await createUser('member');
    await Inquiry.updateOne({ _id: b }, { $set: { phone: member.phone, email: member.email } });

    expect((await send(admin, 'post', `${base}/${a}/enroll`, enrollBody())).status).toBe(201);
    // A retry of the same enrolment is refused and counts nothing more.
    expect((await send(admin, 'post', `${base}/${a}/enroll`, enrollBody())).status).toBe(409);
    expect(
      (await send(admin, 'post', `${base}/${b}/link`, { userId: String(member._id) })).status,
    ).toBe(200);
    expect(await stats()).toEqual([
      { month: MONTH, source: 'meta_ads', campaignKey: 'new year', created: 2, enrolled: 2 },
    ]);
  });

  it('moves an open inquiry between counters when its source or campaign is edited', async () => {
    const id = (await postInquiry(admin, { source: 'walk_in' })).body.inquiry.id as string;
    await send(admin, 'patch', `${base}/${id}`, { source: 'meta_ads', campaign: 'New Year' });
    expect(await stats()).toEqual([
      { month: MONTH, source: 'meta_ads', campaignKey: 'new year', created: 1, enrolled: 0 },
      { month: MONTH, source: 'walk_in', campaignKey: '', created: 0, enrolled: 0 },
    ]);
    await send(admin, 'patch', `${base}/${id}`, { campaign: 'Pilates Launch' });
    await send(admin, 'patch', `${base}/${id}`, { notes: 'unrelated edit' });
    expect((await stats()).filter((s) => s.created > 0)).toEqual([
      { month: MONTH, source: 'meta_ads', campaignKey: 'pilates launch', created: 1, enrolled: 0 },
    ]);
  });

  it('keeps every counter when a lost inquiry is purged after 180 days, and when the owner deletes one', async () => {
    const lost = (await postInquiry(admin, { source: 'meta_ads', campaign: 'New Year' })).body
      .inquiry.id as string;
    const gone = (await postInquiry(admin, { source: 'walk_in' })).body.inquiry.id as string;
    await send(admin, 'post', `${base}/${lost}/lose`, { reason: 'price' });
    const before = await stats();

    // What the TTL monitor does at purgeAt: the row is deleted. (The monitor itself runs once a minute.)
    const purgeAt = purgeAtFor('lost', INQUIRY_NOW)!;
    expect((await Inquiry.findById(lost).lean())!.purgeAt).toEqual(purgeAt);
    await Inquiry.deleteOne({ _id: lost });
    expect((await send(owner, 'delete', `${base}/${gone}`)).status).toBe(204);

    expect(await Inquiry.countDocuments()).toBe(0);
    expect(await stats()).toEqual(before);
    expect(before.reduce((n, s) => n + s.created, 0)).toBe(2);
  });
});

describe('a failed lead-stat bump rolls its transaction back', () => {
  it('create: no inquiry, no audit row, no counter', async () => {
    vi.spyOn(LeadMonthStat, 'updateOne').mockRejectedValueOnce(new Error('counter down'));
    const res = await postInquiry(admin);
    expect(res.status).toBe(500);
    expect(await Inquiry.countDocuments()).toBe(0);
    expect(await AuditLog.countDocuments({ action: 'inquiry.create' })).toBe(0);
    expect(await LeadMonthStat.countDocuments()).toBe(0);
  });

  it('enrol: no member is created and the inquiry stays open', async () => {
    const id = (await postInquiry(admin)).body.inquiry.id as string;
    const users = await User.countDocuments();
    const stat = await stats();
    vi.spyOn(LeadMonthStat, 'updateOne').mockRejectedValueOnce(new Error('counter down'));
    const res = await send(admin, 'post', `${base}/${id}/enroll`, enrollBody());
    expect(res.status).toBe(500);
    expect(await User.countDocuments()).toBe(users);
    expect(await Inquiry.findById(id).lean()).toMatchObject({ status: 'new', open: true });
    expect(
      await AuditLog.countDocuments({ action: { $in: ['inquiry.enroll', 'user.create'] } }),
    ).toBe(0);
    expect(await stats()).toEqual(stat);
  });

  it('link: the inquiry stays open', async () => {
    const member = await createUser('member');
    const id = (await postInquiry(admin, { phone: member.phone! })).body.inquiry.id as string;
    vi.spyOn(LeadMonthStat, 'updateOne').mockRejectedValueOnce(new Error('counter down'));
    const res = await send(admin, 'post', `${base}/${id}/link`, { userId: String(member._id) });
    expect(res.status).toBe(500);
    expect(await Inquiry.findById(id).lean()).toMatchObject({
      status: 'new',
      open: true,
      userId: null,
    });
  });

  it('edit: the source change is rolled back with the counter move', async () => {
    const id = (await postInquiry(admin, { source: 'walk_in' })).body.inquiry.id as string;
    vi.spyOn(LeadMonthStat, 'updateOne').mockRejectedValueOnce(new Error('counter down'));
    const res = await send(admin, 'patch', `${base}/${id}`, { source: 'phone' });
    expect(res.status).toBe(500);
    expect((await Inquiry.findById(id).lean())!.source).toBe('walk_in');
  });
});

describe('lead_month_stats model', () => {
  it('has one counter per month, source and campaign key', async () => {
    const row = {
      month: '2026-12',
      source: 'meta_ads' as const,
      campaignKey: 'a',
      created: 1,
      enrolled: 0,
    };
    await LeadMonthStat.create(row);
    await expect(LeadMonthStat.create(row)).rejects.toMatchObject({ code: 11000 });
    await LeadMonthStat.create({ ...row, campaignKey: 'b' });
    await expect(LeadMonthStat.create({ ...row, campaignKey: 'c', created: -1 })).rejects.toThrow();
  });
});

describe('npm run job:lead-stats (rebuildLeadStats)', () => {
  const seedMixed = async () => {
    const at = (iso: string) => new Date(iso);
    // 2026-11 (IST): created 2026-11-30 19:00Z is 2026-12-01 00:30 IST, so it is a December lead.
    await seedInquiry({ source: 'walk_in', createdAt: at('2026-11-10T06:00:00Z') });
    await seedInquiry({ source: 'walk_in', createdAt: at('2026-11-30T19:00:00Z') });
    await seedInquiry({
      source: 'meta_ads',
      campaign: 'New Year',
      campaignKey: 'new year',
      createdAt: at('2026-12-02T06:00:00Z'),
    });
    await seedInquiry({
      source: 'meta_ads',
      campaign: 'New Year',
      campaignKey: 'new year',
      status: 'enrolled',
      createdAt: at('2026-12-03T06:00:00Z'),
    });
    await seedInquiry({
      source: 'meta_ads',
      status: 'lost',
      createdAt: at('2026-12-04T06:00:00Z'),
    });
  };

  it('rebuilds the counters from the inquiries that exist, by IST month, source and campaign', async () => {
    await seedMixed();
    const r = await rebuildLeadStats();
    expect(r).toMatchObject({ keys: 4, created: 5, enrolled: 1, keptHigher: 0 });
    expect(await stats()).toEqual([
      { month: '2026-11', source: 'walk_in', campaignKey: '', created: 1, enrolled: 0 },
      { month: '2026-12', source: 'meta_ads', campaignKey: '', created: 1, enrolled: 0 },
      { month: '2026-12', source: 'meta_ads', campaignKey: 'new year', created: 2, enrolled: 1 },
      { month: '2026-12', source: 'walk_in', campaignKey: '', created: 1, enrolled: 0 },
    ]);
  });

  it('equals the counters the live bumps produce, and is idempotent', async () => {
    await postInquiry(admin, { source: 'walk_in' });
    await postInquiry(admin, { source: 'meta_ads', campaign: 'New Year' });
    const id = (await postInquiry(admin, { source: 'meta_ads', campaign: 'New Year' })).body.inquiry
      .id as string;
    await send(admin, 'post', `${base}/${id}/enroll`, enrollBody());
    const live = await stats();
    await rebuildLeadStats();
    expect(await stats()).toEqual(live);
    await rebuildLeadStats();
    expect(await stats()).toEqual(live);
    await rebuildLeadStats({ replace: true });
    expect(await stats()).toEqual(live);
  });

  it('never lowers a counter by default (inquiries purged earlier are not forgotten), but replace does', async () => {
    await seedMixed();
    await LeadMonthStat.create({
      month: '2026-12',
      source: 'meta_ads',
      campaignKey: 'new year',
      campaign: 'New Year',
      created: 9, // seven of these were lost and purged
      enrolled: 2,
    });
    await LeadMonthStat.create({
      month: '2026-05',
      source: 'phone',
      campaignKey: '',
      created: 4,
      enrolled: 1,
    });

    const r = await rebuildLeadStats();
    expect(r.keptHigher).toBe(1);
    const merged = await stats();
    expect(merged.find((s) => s.campaignKey === 'new year')).toMatchObject({
      created: 9,
      enrolled: 2,
    });
    expect(merged.find((s) => s.month === '2026-05')).toMatchObject({ created: 4, enrolled: 1 });
    // Counters the inquiries now show higher are raised.
    expect(merged.find((s) => s.month === '2026-11')).toMatchObject({ created: 1 });

    await rebuildLeadStats({ replace: true });
    const replaced = await stats();
    expect(replaced.find((s) => s.campaignKey === 'new year')).toMatchObject({
      created: 2,
      enrolled: 1,
    });
    expect(replaced.find((s) => s.month === '2026-05')).toBeUndefined();
  });

  it('holds counts only: no name, phone, email or inquiry id', async () => {
    await seedMixed();
    await rebuildLeadStats();
    const raw = JSON.stringify(await LeadMonthStat.find({}).lean());
    expect(raw).not.toMatch(/Lead \d|\+91|@|clientId|createdBy/);
  });
});
