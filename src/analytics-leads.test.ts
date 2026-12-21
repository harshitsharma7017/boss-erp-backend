import { Types } from 'mongoose';
import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import {
  INQUIRY_SOURCES,
  leadsReportSchema,
  type InquirySource,
  type LeadsReport,
} from './contract';
import { nameKeyOf } from './domain/text/name-key';
import { AuditLog } from './models/audit-log';
import { Expense } from './models/expense';
import { Inquiry } from './models/inquiry';
import { LeadMonthStat } from './models/lead-month-stat';
import { createUser, csrfToken, loginAs } from './test/auth-helpers';
import { FIN_NOW, clearFinance, syncFinanceIndexes } from './test/finance-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { syncInquiryIndexes } from './test/inquiry-helpers';
import { metaFixture } from './test/meta-fixtures';
import { rebuildLeadStats } from './services/leads/lead-stats';

type Agent = ReturnType<typeof request.agent>;
let now = FIN_NOW; // 11:30 IST on 2026-12-17
const app = createApp({ env: testEnv(), clock: () => now, importsPerHour: 1000 });
const spender = new Types.ObjectId();
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let member: Agent;

beforeAll(async () => {
  await connectTestDb();
  await syncFinanceIndexes();
  await syncInquiryIndexes();
  await LeadMonthStat.syncIndexes();
  for (const r of ['owner', 'admin', 'trainer', 'member'] as const) await createUser(r);
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  now = FIN_NOW;
  await clearFinance();
  await Inquiry.deleteMany({});
  await LeadMonthStat.deleteMany({});
  await AuditLog.deleteMany({});
});

const report = async (from: string, to: string) => {
  const res = await owner.get(`/api/admin/analytics/leads?from=${from}&to=${to}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(leadsReportSchema.safeParse(res.body).success).toBe(true);
  return res.body as LeadsReport;
};

let seq = 0;
const stat = (
  month: string,
  source: InquirySource,
  created: number,
  enrolled = 0,
  campaign: string | null = null,
) =>
  LeadMonthStat.create({
    month,
    source,
    campaignKey: campaign ? campaign.trim().replace(/\s+/g, ' ').toLowerCase() : '',
    campaign,
    created,
    enrolled,
  });
const spend = (
  date: string,
  amountPaise: number,
  over: Record<string, unknown> = {},
  campaign: string | null = null,
) =>
  Expense.create({
    date,
    category: 'marketing',
    channel: 'meta_ads',
    amountPaise,
    campaign,
    // As phase C stores it: lower case and trimmed, inner spaces untouched.
    campaignKey: campaign ? nameKeyOf(campaign) : null,
    recordedBy: spender,
    clientId: `lx-${++seq}`,
    ...over,
  });

/**
 * The leads fixture, today 2026-12-17.
 * Leads (counted by creation month):
 *   Oct: walk_in 4, phone 1, Meta 6 "New Year Transformation" (1 enrolled)
 *   Nov: walk_in 2, Meta 10 "New Year Transformation" (2 enrolled), 5 "Pilates Launch", 2 "Diwali Offer"
 *   Dec: walk_in 3, no Meta leads
 * Meta spend (marketing, channel meta_ads, live):
 *   Oct: NYT 6,000
 *   Nov: "New  Year Transformation " 15,000 (a different spelling of one campaign), Pilates Launch 8,000,
 *        no campaign 2,000. Left out: a voided 99,000, Google ads 5,000, and rent 60,000.
 *   Dec: NYT 12,000, "Retargeting" 3,000 (no leads)
 */
async function fixture() {
  await stat('2026-10', 'walk_in', 4);
  await stat('2026-10', 'phone', 1);
  await stat('2026-10', 'meta_ads', 6, 1, 'New Year Transformation');
  await stat('2026-11', 'walk_in', 2);
  await stat('2026-11', 'meta_ads', 10, 2, 'New Year Transformation');
  await stat('2026-11', 'meta_ads', 5, 0, 'Pilates Launch');
  await stat('2026-11', 'meta_ads', 2, 0, 'Diwali Offer');
  await stat('2026-12', 'walk_in', 3);
  await spend('2026-10-10', 600000, {}, 'New Year Transformation');
  await spend('2026-11-10', 1500000, {}, 'New  Year Transformation ');
  await spend('2026-11-15', 800000, {}, 'Pilates Launch');
  await spend('2026-11-20', 200000);
  await spend(
    '2026-11-21',
    9900000,
    { voidedAt: new Date('2026-11-22T05:00:00Z') },
    'Pilates Launch',
  );
  await spend('2026-11-22', 500000, { channel: 'google_ads' }, 'New Year Transformation');
  await spend('2026-11-01', 6000000, { category: 'rent', channel: null });
  await spend('2026-12-05', 1200000, {}, 'New Year Transformation');
  await spend('2026-12-06', 300000, {}, 'Retargeting');
}

describe('GET /admin/analytics/leads: months (ANA-09)', () => {
  it('shows leads by source, Meta spend and cost per lead for each month', async () => {
    await fixture();
    const r = await report('2026-10', '2026-12');
    expect(
      r.months.map((m) => [
        m.month,
        m.totalLeads,
        m.metaLeads,
        m.metaEnrolled,
        m.metaSpendPaise,
        m.cplPaise,
        m.cplReason,
        m.partial,
      ]),
    ).toEqual([
      ['2026-10', 11, 6, 1, 600000, 100000, null, false],
      ['2026-11', 19, 17, 2, 2500000, 147059, null, false], // 2,500,000 / 17 = 147,058.8
      ['2026-12', 3, 0, 0, 1500000, null, 'no_leads', true],
    ]);
    expect(r.months[0]!.bySource).toEqual({
      walk_in: 4,
      phone: 1,
      referral: 0,
      social: 0,
      other: 0,
      meta_ads: 6,
      website: 0,
      ai_call: 0,
    });
    expect(Object.keys(r.months[1]!.bySource)).toEqual([...INQUIRY_SOURCES]);
    expect(r.totals).toEqual({
      metaLeads: 23,
      metaEnrolled: 3,
      metaSpendPaise: 4600000,
      cplPaise: 200000,
      cplReason: null,
    });
    expect([r.from, r.to, r.currentMonth]).toEqual(['2026-10', '2026-12', '2026-12']);
  });

  it('a month with spend and no leads is null with the reason, never a divide by zero', async () => {
    await spend('2026-12-05', 1200000, {}, 'New Year Transformation');
    const r = await report('2026-12', '2026-12');
    expect(r.months[0]).toMatchObject({
      metaLeads: 0,
      metaSpendPaise: 1200000,
      cplPaise: null,
      cplReason: 'no_leads',
    });
    expect(r.totals).toMatchObject({ cplPaise: null, cplReason: 'no_leads' });
    expect(JSON.stringify(r)).not.toMatch(/NaN|Infinity/);
  });

  it('leads with no Meta spend entered yet are null with no_spend, not a false zero', async () => {
    await stat('2026-12', 'meta_ads', 4, 0, 'New Year Transformation');
    const r = await report('2026-12', '2026-12');
    expect(r.months[0]).toMatchObject({
      metaLeads: 4,
      metaSpendPaise: 0,
      cplPaise: null,
      cplReason: 'no_spend',
    });
  });

  it('an empty range is all zeros with a reason', async () => {
    const r = await report('2026-10', '2026-12');
    expect(
      r.months.every(
        (m) => m.totalLeads === 0 && m.cplPaise === null && m.cplReason === 'no_leads',
      ),
    ).toBe(true);
    expect(r.campaigns).toEqual([]);
    expect(r.unassignedSpendPaise).toBe(0);
  });

  it('counts spend by the IST day it was dated: the last day and the first day of a month', async () => {
    await stat('2026-11', 'meta_ads', 1, 0, 'A');
    await stat('2026-12', 'meta_ads', 1, 0, 'A');
    await spend('2026-11-30', 100000, {}, 'A');
    await spend('2026-12-01', 200000, {}, 'A');
    const r = await report('2026-11', '2026-12');
    expect(r.months.map((m) => m.metaSpendPaise)).toEqual([100000, 200000]);
  });

  it('says plainly that nothing is synced from Meta', async () => {
    const r = await report('2026-12', '2026-12');
    expect(r.dataSources).toEqual({
      leads: 'staff_entry_and_csv_import',
      spend: 'owner_expenses',
      synced: false,
    });
  });
});

describe('GET /admin/analytics/leads: campaigns (ANA-09)', () => {
  it('matches spend and leads on the normalised campaign key, and keeps unassigned spend apart', async () => {
    await fixture();
    const r = await report('2026-10', '2026-12');
    expect(r.campaigns).toEqual([
      // Spend "New  Year Transformation " (two spaces, a trailing one) joins "New Year Transformation".
      {
        campaign: 'New Year Transformation',
        leads: 16,
        enrolled: 3,
        spendPaise: 3300000,
        cplPaise: 206250,
        cplReason: null,
      },
      {
        campaign: 'Pilates Launch',
        leads: 5,
        enrolled: 0,
        spendPaise: 800000,
        cplPaise: 160000,
        cplReason: null,
      },
      {
        campaign: 'Diwali Offer',
        leads: 2,
        enrolled: 0,
        spendPaise: 0,
        cplPaise: null,
        cplReason: 'no_spend',
      },
      {
        campaign: 'Retargeting',
        leads: 0,
        enrolled: 0,
        spendPaise: 300000,
        cplPaise: null,
        cplReason: 'no_leads',
      },
    ]);
    expect(r.unassignedSpendPaise).toBe(200000);
    expect(r.unassignedLeads).toBe(0);
    // Everything adds up: campaigns plus unassigned are the whole Meta spend and the whole Meta leads.
    expect(r.campaigns.reduce((n, c) => n + c.spendPaise, 0) + r.unassignedSpendPaise).toBe(
      r.totals.metaSpendPaise,
    );
    expect(r.campaigns.reduce((n, c) => n + c.leads, 0) + r.unassignedLeads).toBe(
      r.totals.metaLeads,
    );
  });

  it('reports Meta leads that have no campaign as unassigned leads', async () => {
    await stat('2026-12', 'meta_ads', 3, 1);
    await spend('2026-12-05', 300000, {}, 'X');
    const r = await report('2026-12', '2026-12');
    expect(r.unassignedLeads).toBe(3);
    expect(r.months[0]).toMatchObject({ metaLeads: 3, metaEnrolled: 1, cplPaise: 100000 });
    expect(r.campaigns.map((c) => c.campaign)).toEqual(['X']);
  });

  it('narrows to the months asked for', async () => {
    await fixture();
    const r = await report('2026-11', '2026-11');
    expect(r.campaigns.map((c) => [c.campaign, c.leads, c.spendPaise])).toEqual([
      ['New Year Transformation', 10, 1500000],
      ['Pilates Launch', 5, 800000],
      ['Diwali Offer', 2, 0],
    ]);
    expect(r.unassignedSpendPaise).toBe(200000);
  });
});

describe('leads reach the report from the app (ANA-08, ANA-09, ANA-10)', () => {
  it('a CSV import and a hand-entered Meta lead show up as Meta leads, with the spend beside them', async () => {
    const token = await csrfToken(admin);
    const up = await admin
      .post('/api/admin/inquiries/import')
      .set('X-CSRF-Token', token)
      .attach('file', metaFixture('ads-manager-snake.csv'), 'leads.csv');
    expect(up.body.created).toBe(3);
    await spend('2026-12-03', 450000, {}, 'new year transformation');
    await spend('2026-12-04', 100000, {}, 'Pilates Launch');
    const r = await report('2026-12', '2026-12');
    expect(r.months[0]).toMatchObject({ metaLeads: 3, metaSpendPaise: 550000, cplPaise: 183333 });
    expect(r.campaigns.map((c) => [c.campaign, c.leads, c.spendPaise, c.cplPaise])).toEqual([
      ['New Year Transformation', 2, 450000, 225000],
      ['Pilates Launch', 1, 100000, 100000],
    ]);
  });

  it('the history survives the purge: deleting the inquiries leaves the report unchanged', async () => {
    const token = await csrfToken(admin);
    await admin
      .post('/api/admin/inquiries/import')
      .set('X-CSRF-Token', token)
      .attach('file', metaFixture('ads-manager-snake.csv'), 'leads.csv');
    const before = await report('2026-12', '2026-12');
    await Inquiry.deleteMany({}); // what the 180-day purge does to lost inquiries
    expect(await report('2026-12', '2026-12')).toEqual(before);
    // And the rebuild job, which can only see what is left, does not lower it.
    await rebuildLeadStats();
    expect(await report('2026-12', '2026-12')).toEqual(before);
    expect(before.months[0]!.metaLeads).toBe(3);
  });
});

describe('GET /admin/analytics/leads: access and range (X-01)', () => {
  it('is owner only: admin, trainer and member get 403, anonymous 401', async () => {
    const path = '/api/admin/analytics/leads?from=2026-12&to=2026-12';
    for (const a of [admin, trainer, member]) expect((await a.get(path)).status).toBe(403);
    const { default: supertest } = await import('supertest');
    expect((await supertest(app).get(path)).status).toBe(401);
    expect((await owner.get(path)).status).toBe(200);
  });

  it('rejects a bad range with 400', async () => {
    const bad = async (q: string) =>
      (await owner.get(`/api/admin/analytics/leads?${q}`)).body.error.code;
    expect(await bad('from=2026-12&to=2027-01')).toBe('range_invalid');
    expect(await bad('from=2026-12&to=2026-11')).toBe('range_invalid');
    expect(await bad('from=2024-01&to=2026-01')).toBe('range_invalid');
    expect(await bad('to=2026-12')).toBe('validation_error');
  });
});
