import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import sharp from 'sharp';
import { Comment } from '../models/comment';
import { Media } from '../models/media';
import { Post } from '../models/post';
import { Report } from '../models/report';
import { PostLike } from '../models/post-like';
import { Story } from '../models/story';
import { BadgeAward } from '../models/badge-award';
import { BodyMeasurement } from '../models/body-measurement';
import { User } from '../models/user';
import { hasPhoneLike } from '../test/assert-no-phone';
import { login } from '../test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from '../test/helpers';
import { LocalDiskMediaStore } from '../services/media/local-store';
import { tempMediaDir } from '../test/media-fixtures';
import { runSeed } from './run-seed';
import { CheckIn } from '../models/check-in';
import { GymEventModel } from '../models/event';
import { Inquiry } from '../models/inquiry';
import { Notification } from '../models/notification';
import { runRenewalSweep } from '../jobs/handlers/renewal-sweep';
import { disabledMessageChannel } from '../services/messaging/channel';
import { Notifier } from '../services/notifier';
import { RecordingJobQueue } from '../test/recording-queue';
import { MealLog } from '../models/meal-log';
import { daySummary } from '../services/diet/summary';
import { myRank } from '../services/checkins/rank';
import { streakFor } from '../services/checkins/stats';

let store: LocalDiskMediaStore;
let cleanup: () => Promise<void>;
beforeAll(async () => {
  await connectTestDb();
  const tmp = await tempMediaDir();
  cleanup = tmp.cleanup;
  store = new LocalDiskMediaStore(tmp.dir, '/media/u');
});
afterAll(async () => {
  await closeTestDb();
  await cleanup();
});

describe('runSeed', () => {
  it('inserts the QA data set and is repeatable', async () => {
    await runSeed(store);
    await runSeed(store);
    const db = mongoose.connection.db!;
    expect(await User.countDocuments()).toBe(13);
    expect(await db.collection('rosterEntries').countDocuments()).toBe(35);
    expect(await db.collection('shiftTypes').countDocuments()).toBe(4);
    expect(await db.collection('coverRules').countDocuments()).toBe(4);
    expect(await db.collection('settings').countDocuments()).toBe(1);
    const idx = await db.collection('rosterEntries').indexes();
    expect(idx.some((i) => i.unique && JSON.stringify(i.key) === '{"trainerId":1,"date":1}')).toBe(
      true,
    );
    expect(await db.collection('posts').countDocuments()).toBe(121);
    expect(await db.collection('stories').countDocuments()).toBe(10);
    expect(await db.collection('reports').countDocuments()).toBe(3);
    expect(await db.collection('comments').countDocuments()).toBe(30);
    expect(await db.collection('channels').countDocuments()).toBe(4);
    expect(await db.collection('media').countDocuments()).toBe(133);
    expect(await db.collection('check_ins').countDocuments()).toBe(85);
    expect(await db.collection('check_in_stats').countDocuments()).toBe(5);
    expect(await db.collection('events').countDocuments()).toBe(3);
    expect(await db.collection('inquiries').countDocuments()).toBe(10); // 6 walk-in/phone + 4 Meta ads (phase D)
    expect(await db.collection('modes').countDocuments()).toBe(2);
    expect(await db.collection('plans').countDocuments()).toBe(7);
    expect(await db.collection('batches').countDocuments()).toBe(4);
    expect(await db.collection('offers').countDocuments()).toBe(3);
    expect(await db.collection('memberships').countDocuments()).toBe(7);
    expect(await db.collection('payments').countDocuments()).toBe(13);
    expect(await db.collection('expenses').countDocuments()).toBe(19);
    expect(await db.collection('kpi_targets').countDocuments()).toBe(7);
    expect(await db.collection('staff_targets').countDocuments()).toBe(4);
    expect(await db.collection('staff_tasks').countDocuments()).toBe(5);
    expect(await db.collection('postLikes').countDocuments()).toBeGreaterThan(100);
    expect(await User.findOne({ role: 'owner' })).toMatchObject({ firstName: 'Boss' });
  }, 120_000); // two full seeds through the image pipeline; slow when the suite runs in parallel

  it('gives every user a boss.local email and the seed password', async () => {
    await runSeed(store, new Date(), 'Seed-Password-1');
    const emails = (await User.find({}).lean()).map((u) => u.email);
    expect(emails).toEqual(expect.arrayContaining(['owner@boss.local', 'rahul@boss.local']));
    for (const e of emails) expect(e).toMatch(/^[a-z]+@boss\.local$/);
    const app = createApp({ env: testEnv() });
    const res = await login(request.agent(app), 'rahul@boss.local', 'Seed-Password-1');
    expect(res.status).toBe(200);
    expect(res.body.mustChangePassword).toBe(false);
  }, 120_000);

  it('seeds posts and stories with real WebP variants, blurhash and unique files', async () => {
    await runSeed(store);
    const post = (await Post.findOne({}).sort({ createdAt: -1 }).lean())!;
    expect(post.media).toHaveLength(1);
    const m = post.media[0]!;
    expect(m.blurhash.length).toBeGreaterThan(10);
    for (const v of Object.values(m.variants!)) {
      const meta = await sharp(await store.get(v.key)).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.width).toBe(v.width);
    }
    expect(m.variants!.thumb!.key).not.toBe(m.variants!.full!.key);
    const keys = new Set((await Post.find({}).lean()).map((p) => p.media[0]!.variants!.full!.key));
    expect(keys.size).toBe(121);
    const likes = await PostLike.countDocuments();
    const sum = (await Post.find({}).lean()).reduce((a, p) => a + p.likeCount, 0);
    expect(likes).toBe(sum);
    const story = (await Story.findOne({ isChallenge: true }).lean())!;
    expect(story.media.width).toBeGreaterThan(0);
    expect(story.pinned).toBe(true);
    const indexes = await Story.collection.indexes();
    expect(indexes.some((i) => i.expireAfterSeconds === 0)).toBe(true);
  }, 120_000);

  it('seeds derived comment counts, report snapshots with held evidence, and the staff post', async () => {
    await runSeed(store);
    const posts = await Post.find({}).lean();
    for (const p of posts) {
      expect(await Comment.countDocuments({ postId: p._id, status: 'published' })).toBe(
        p.commentCount,
      );
    }
    const reports = await Report.find({}).sort({ _id: 1 }).lean();
    expect(reports.map((r) => r.targetType)).toEqual(['post', 'post', 'comment']);
    for (const r of reports.slice(0, 2)) {
      expect(r.snapshot?.media?.variants?.full?.key).toBeTruthy();
      const held = await Media.findOne({ 'attachedTo.id': r.targetId }).lean();
      expect(held?.evidenceHold).toBe(true);
    }
    expect(reports[2]!.snapshot?.postId).toBeTruthy();
    expect(await Media.countDocuments({ evidenceHold: true })).toBe(2);
    const staff = await Post.findOne({ authorRole: 'owner' }).lean();
    expect(staff?.media).toHaveLength(1);
  }, 120_000);

  it('seeds the member Home data: streaks, rank, opt-out and events with a real photo', async () => {
    const now = new Date('2026-12-14T07:30:00Z'); // 13:00 IST
    await runSeed(store, now);
    const id = async (firstName: string) => (await User.findOne({ firstName }))!.id as string;
    const today = '2026-12-14';
    const aarav = await streakFor(await id('Aarav'), today);
    expect(aarav).toMatchObject({ state: 'active', current: 18, best: 18, checkedInToday: false });
    expect(await streakFor(await id('Kabir'), today)).toMatchObject({ state: 'ended', best: 25 });
    expect((await streakFor(await id('Diya'), today)).state).toBe('none');
    expect(await myRank(await id('Aarav'), today)).toMatchObject({
      rank: 2,
      rankedCount: 4,
      visits: 18,
    });
    expect((await myRank(await id('Ishaan'), today)).status).toBe('opted_out');
    expect(await CheckIn.countDocuments({ date: today, voidedAt: { $ne: null } })).toBe(1);
    const hyrox = (await GymEventModel.findOne({ title: 'HYROX Bootcamp' }).lean())!;
    expect(hyrox).toMatchObject({
      date: '2026-12-15',
      startTime: '06:00',
      endTime: '07:00',
      location: 'Boss Gandhipark',
      status: 'scheduled',
    });
    const meta = await sharp(await store.get(hyrox.photo!.variants!.medium!.key)).metadata();
    expect(meta.format).toBe('webp');
    expect(await Media.findById(hyrox.photo!.mediaId).lean()).toMatchObject({
      kind: 'event',
      attachedTo: { type: 'event' },
    });
    expect(await GymEventModel.countDocuments({ status: 'cancelled' })).toBe(1);
    expect(await GymEventModel.countDocuments({ endsAt: { $lte: now } })).toBe(1);
  }, 120_000);

  it('seeds the Diet diary: Aarav 1,000 kcal today with a real lunch photo, goals and consent', async () => {
    const now = new Date('2026-12-14T07:30:00Z');
    await runSeed(store, now);
    const id = async (firstName: string) => (await User.findOne({ firstName }))!.id as string;
    const aarav = await id('Aarav');
    const summary = await daySummary(aarav, '2026-12-14');
    expect(summary).toMatchObject({ mealsLogged: 2, totals: { kcal: 1000 } });
    expect(summary.remaining.kcal).toBe(1000);
    expect((await daySummary(aarav, '2026-12-13')).totals.kcal).toBe(620);
    const lunch = (await MealLog.findOne({ memberId: aarav, slot: 'lunch' }).lean())!;
    expect(lunch).toMatchObject({ source: 'ai', status: 'logged' });
    const photo = (await Media.findById(lunch.photoMediaId).lean())!;
    expect(photo).toMatchObject({ kind: 'meal', status: 'attached', attachedTo: { type: 'meal' } });
    expect(photo.expiresAt!.getTime()).toBe(lunch.createdAt.getTime() + 30 * 86_400_000);
    expect((await sharp(await store.get(photo.variants!.thumb!.key)).metadata()).format).toBe(
      'webp',
    );
    expect(await User.findOne({ firstName: 'Aarav' }).lean()).toMatchObject({
      dietAiConsent: { version: 'diet-ai-v1' },
      nutritionGoals: null,
    });
    expect((await User.findOne({ firstName: 'Kabir' }).lean())!.nutritionGoals).toMatchObject({
      kcal: 2600,
      proteinG: 160,
      carbsG: 300,
      fatG: 80,
    });
    expect(await MealLog.countDocuments({ memberId: await id('Diya') })).toBe(0);
  }, 120_000);
});

describe('runSeed inquiries (INQ-20)', () => {
  it('seeds six inquiries with a due count of 2, the Kabir match, and the indexes', async () => {
    const now = new Date('2026-12-14T07:30:00Z'); // 13:00 IST
    await runSeed(store, now, 'Seed-Password-1');
    expect(await Inquiry.countDocuments()).toBe(10); // the original six plus four Meta ads leads (phase D)
    const indexes = await Inquiry.collection.indexes();
    expect(indexes.some((i) => i.expireAfterSeconds === 0 && i.key.purgeAt === 1)).toBe(true);
    expect(indexes.some((i) => i.unique && i.partialFilterExpression?.open === true)).toBe(true);

    const app = createApp({ env: testEnv(), clock: () => now });
    const agent = request.agent(app);
    expect((await login(agent, 'owner@boss.local', 'Seed-Password-1')).status).toBe(200);
    expect((await agent.get('/api/admin/inquiries/due-count')).body).toEqual({ count: 2 });
    const due = (await agent.get('/api/admin/inquiries?view=due')).body.inquiries;
    expect(due.map((i: { name: string; due: string }) => [i.name, i.due])).toEqual([
      ['Karan', 'overdue'],
      ['Ananya', 'today'],
    ]);
    const open = (await agent.get('/api/admin/inquiries?view=open')).body.inquiries;
    expect(open).toHaveLength(7); // the original four plus three open Meta leads, none due
    const kabir = open.find((i: { name: string }) => i.name === 'Kabir S.');
    const detail = (await agent.get(`/api/admin/inquiries/${kabir.id}`)).body.inquiry;
    expect(detail.match).toMatchObject({ firstName: 'Kabir' });
    const enrolled = (await agent.get('/api/admin/inquiries?view=enrolled')).body.inquiries;
    expect(enrolled).toHaveLength(1);
    const aarav = (await agent.get(`/api/admin/inquiries/${enrolled[0].id}`)).body.inquiry;
    expect(aarav.member).toMatchObject({ firstName: 'Aarav' });
    expect((await agent.get('/api/admin/inquiries?view=lost')).body.inquiries).toHaveLength(2);
  }, 120_000);
});

describe('runSeed leads and sales (X-04 phase D)', () => {
  it('seeds Meta leads whose counters, cost per lead, sales and conversion read right through the API', async () => {
    const now = new Date('2026-12-14T07:30:00Z');
    await runSeed(store, now, 'Seed-Password-1');
    const app = createApp({ env: testEnv(), clock: () => now });
    const agent = request.agent(app);
    expect((await login(agent, 'owner@boss.local', 'Seed-Password-1')).status).toBe(200);

    const leads = (await agent.get('/api/admin/analytics/leads?from=2026-11&to=2026-12')).body;
    expect(leads.dataSources).toEqual({
      leads: 'staff_entry_and_csv_import',
      spend: 'owner_expenses',
      synced: false,
    });
    expect(
      leads.months.map((m: Record<string, unknown>) => [
        m.month,
        m.metaLeads,
        m.metaSpendPaise,
        m.cplPaise,
      ]),
    ).toEqual([
      ['2026-11', 3, 2_300_000, 766_667],
      ['2026-12', 1, 1_200_000, 1_200_000],
    ]);
    expect(
      leads.campaigns.map((c: Record<string, unknown>) => [
        c.campaign,
        c.leads,
        c.spendPaise,
        c.cplPaise,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['New Year Transformation', 3, 2_700_000, 900_000],
        ['Pilates Launch', 1, 800_000, 800_000],
      ]),
    );
    expect(leads.totals).toMatchObject({ metaLeads: 4, metaSpendPaise: 3_500_000 });

    // The lost Meta lead is still in the list and its counter survives a purge: the counters are separate.
    expect(
      await mongoose.connection.db!.collection('lead_month_stats').countDocuments(),
    ).toBeGreaterThan(0);

    const sales = (await agent.get('/api/admin/analytics/sales?from=2026-01&to=2026-12')).body;
    const totals = sales.conversion.reduce(
      (a: { ended: number; toYear: number; notRenewed: number }, m: Record<string, number>) => ({
        ended: a.ended + m.ended!,
        toYear: a.toYear + m.toYear!,
        notRenewed: a.notRenewed + m.notRenewed!,
      }),
      { ended: 0, toYear: 0, notRenewed: 0 },
    );
    expect(totals).toMatchObject({ ended: 2, toYear: 1, notRenewed: 1 });
  }, 120_000);
});

describe('runSeed finance (X-04 phase A)', () => {
  it('seeds the catalog and memberships whose renewal states come out right through the API', async () => {
    const now = new Date('2026-12-14T07:30:00Z');
    await runSeed(store, now, 'Seed-Password-1');
    const app = createApp({ env: testEnv(), clock: () => now });
    const agent = request.agent(app);
    expect((await login(agent, 'owner@boss.local', 'Seed-Password-1')).status).toBe(200);

    const catalog = (await agent.get('/api/admin/catalog')).body;
    expect(catalog.modes.map((m: { name: string }) => m.name)).toEqual(['Gym', 'Pilates']);
    expect(catalog.modes.every((m: { preset: unknown }) => m.preset)).toBe(true);

    const rows = async (view: string) =>
      (
        (await agent.get(`/api/admin/members?view=${view}`)).body.members as {
          member: { firstName: string };
          current: { renewal: string | null; state: string } | null;
          balancePaise: number;
        }[]
      ).map((r) => r.member.firstName);
    expect(await rows('due')).toEqual(['Aarav']);
    expect(await rows('overdue')).toEqual(['Meera']);
    expect(await rows('lapsed')).toEqual(['Rohan']);
    expect(await rows('none')).toEqual(['Ishaan']);
    expect(await rows('dues')).toEqual(['Diya']);
    const all = (await agent.get('/api/admin/members?view=all')).body.members;
    const diya = all.find((r: { member: { firstName: string } }) => r.member.firstName === 'Diya');
    expect(diya.balancePaise).toBe(500_000);
    expect(diya.current.plan.name).toBe('Pilates 12 months');

    const payments = (await agent.get('/api/admin/payments?from=2026-01-01&to=2026-12-14')).body;
    expect(payments.payments.length).toBe(13);
    expect(payments.payments.filter((p: { voided: boolean }) => p.voided)).toHaveLength(1);

    const load = (await agent.get('/api/admin/trainers/load')).body;
    expect(JSON.stringify(load)).toContain('Rahul');
    expect((await agent.get('/api/admin/business-settings')).body).toMatchObject({
      trainerClientLimit: 25,
    });
  }, 120_000);
});

describe('runSeed renewals (X-04 phase B)', () => {
  it('seeds the reminders of Meera; the first sweep sends the d7 of Aarav and the overdue of Meera, once', async () => {
    const now = new Date('2026-12-14T07:30:00Z'); // 13:00 IST: inside the reminder hours
    await runSeed(store, now, 'Seed-Password-1');
    expect(await Notification.countDocuments({ type: 'renewal_reminder' })).toBe(3);

    const app = createApp({ env: testEnv(), clock: () => now });
    const owner = request.agent(app);
    expect((await login(owner, 'owner@boss.local', 'Seed-Password-1')).status).toBe(200);

    const due = (await owner.get('/api/admin/renewals?view=due')).body.rows;
    expect(due.map((r: { member: { firstName: string } }) => r.member.firstName)).toEqual([
      'Aarav',
    ]);
    expect(due[0].lastReminder).toBeNull();
    expect(due[0].member.phone).toMatch(/^\+91/);
    const overdue = (await owner.get('/api/admin/renewals?view=overdue')).body.rows;
    expect(overdue[0].lastReminder).toMatchObject({ stage: 'd0', message: 'not_configured' });
    expect(
      (await owner.get('/api/admin/renewals?view=lapsed')).body.rows.map(
        (r: { member: { firstName: string } }) => r.member.firstName,
      ),
    ).toEqual(['Rohan']);
    expect((await owner.get('/api/admin/renewals/count')).body).toEqual({ due: 1, overdue: 1 });

    const queue = new RecordingJobQueue();
    const deps = { notifier: new Notifier(queue), channel: disabledMessageChannel };
    expect(await runRenewalSweep(now, deps)).toMatchObject({ sent: 2, skipped: 0, failed: 0 });
    expect(await runRenewalSweep(now, deps)).toMatchObject({ sent: 0, skipped: 0 });
    expect(queue.pushes).toHaveLength(2);

    const meera = request.agent(app);
    expect((await login(meera, 'meera@boss.local', 'Seed-Password-1')).status).toBe(200);
    const stages = (await meera.get('/api/notifications')).body.items
      .filter((n: { type: string }) => n.type === 'renewal_reminder')
      .map((n: { payload: { stage: string } }) => n.payload.stage)
      .sort();
    expect(stages).toEqual(['d0', 'd3', 'd7', 'overdue']);
  }, 120_000);
});

describe('runSeed finance report (X-04 phase C)', () => {
  it('seeds 19 expenses (one void) and the owner sees the monthly report; admin does not', async () => {
    const now = new Date('2026-12-14T07:30:00Z');
    await runSeed(store, now, 'Seed-Password-1');
    const app = createApp({ env: testEnv(), clock: () => now });
    const owner = request.agent(app);
    expect((await login(owner, 'owner@boss.local', 'Seed-Password-1')).status).toBe(200);

    const list = (await owner.get('/api/admin/expenses?month=2026-11')).body;
    expect(list.expenses).toHaveLength(6); // rent, salaries, 2 utilities (one void), Pilates Launch, NYT
    expect(list.expenses.filter((e: { voided: boolean }) => e.voided)).toHaveLength(1);
    expect(list.totalPaise).toBe(6000000 + 3000000 + 960000 + 800000 + 1500000);
    const meta = list.expenses.filter((e: { channel: string }) => e.channel === 'meta_ads');
    expect(meta.map((e: { campaign: string }) => e.campaign).sort()).toEqual([
      'New Year Transformation',
      'Pilates Launch',
    ]);

    const report = (await owner.get('/api/admin/analytics/finance?from=2026-07&to=2026-12')).body;
    const row = (m: { month: string }) => report.months.find((x: typeof m) => x.month === m.month);
    expect(row({ month: '2026-07' })).toMatchObject({ incomePaise: 0, expensesPaise: 6000000 });
    expect(
      report.months.map((m: Record<string, number | string>) => [
        m.month,
        m.incomePaise,
        m.expensesPaise,
        m.profitPaise,
        m.billedPaise,
        m.duesOutstandingPaise,
      ]),
    ).toEqual([
      ['2026-07', 0, 6000000, -6000000, 0, 0],
      ['2026-08', 400000, 6850000, -6450000, 400000, 0],
      ['2026-09', 1900000, 14420000, -12520000, 3200000, 1300000],
      ['2026-10', 800000, 10180000, -9380000, 0, 500000],
      ['2026-11', 900000, 12260000, -11360000, 1450000, 1050000],
      ['2026-12', 550000, 7200000, -6650000, 0, 500000],
    ]);
    expect(report.totals).toEqual({
      incomePaise: 4550000,
      expensesPaise: 56910000,
      profitPaise: -52360000,
      billedPaise: 5050000,
      closingDuesPaise: 500000,
    });

    const admin = request.agent(app);
    expect((await login(admin, 'admin@boss.local', 'Seed-Password-1')).status).toBe(200);
    expect((await admin.get('/api/admin/expenses?month=2026-11')).status).toBe(403);
    expect((await admin.get('/api/admin/analytics/finance?from=2026-07&to=2026-12')).status).toBe(
      403,
    );
  }, 120_000);

  it('seeds water, club and call settings, call logs, XP and absence alerts (RB-93)', async () => {
    const now = new Date('2026-12-18T04:30:00Z'); // 10:00 IST: inside the notification hours
    await runSeed(store, now, 'Seed-Password-1');
    const db = mongoose.connection.db!;

    const aarav = (await User.findOne({ firstName: 'Aarav' }).lean())!;
    expect(aarav.waterGoalMl).toBe(3000);
    const water = await db
      .collection('water_logs')
      .find({ memberId: aarav._id })
      .sort({ date: 1 })
      .toArray();
    expect(water.map((w) => [w.date, w.ml])).toEqual([
      ['2026-12-11', 2250],
      ['2026-12-12', 3000],
      ['2026-12-13', 1750],
      ['2026-12-14', 2500],
      ['2026-12-15', 3000],
      ['2026-12-16', 2000],
      ['2026-12-17', 2750],
    ]);

    expect(
      await db
        .collection('club_settings')
        .findOne(
          {},
          { projection: { _id: 0, key: 1, leaderboardNames: 1, staffQrMode: 1, memberPass: 1 } },
        ),
    ).toEqual({
      key: 'default',
      leaderboardNames: true,
      staffQrMode: 'both',
      memberPass: true,
    });
    expect(await db.collection('call_settings').countDocuments({ enabled: false })).toBe(1);
    expect(await db.collection('call_settings').countDocuments({ enabled: true })).toBe(0);

    const calls = await db.collection('call_logs').find({}).sort({ providerCallId: 1 }).toArray();
    expect(calls.map((c) => [c.outcome, c.callerTail])).toEqual([
      ['not_lead', '0412'],
      ['voicemail', '2290'],
      ['existing_member', '7755'],
    ]);
    expect(String(calls[2]!.memberId)).toBe(
      String((await User.findOne({ firstName: 'Kabir' }))!._id),
    );
    expect(hasPhoneLike(JSON.stringify(calls))).toBe(false); // last four digits only
    expect(await db.collection('inquiries').countDocuments()).toBe(10); // no call lead is seeded
    expect(
      await db.collection('inquiries').countDocuments({ origin: { $in: ['website', 'ai_call'] } }),
    ).toBe(0);

    const members = await User.countDocuments({ role: 'member' });
    expect(await db.collection('xp_stats').countDocuments()).toBe(members);
    expect(await db.collection('xp_events').countDocuments()).toBeGreaterThan(0);
    expect(await Notification.countDocuments({ type: 'level_up' })).toBe(0);
    expect(await db.collection('absences').countDocuments()).toBeGreaterThan(0);
    expect(await Notification.countDocuments({ type: 'absence_member' })).toBeGreaterThan(0);

    const app = createApp({ env: testEnv(), clock: () => now });
    const aaravAgent = request.agent(app);
    expect((await login(aaravAgent, 'aarav@boss.local', 'Seed-Password-1')).status).toBe(200);
    const mine = await aaravAgent.get('/api/members/me/water');
    expect(mine.status).toBe(200);
    expect(mine.body.goalMl).toBe(3000);
    expect(mine.body.days).toHaveLength(7);
    const levels = await aaravAgent.get('/api/members/me/levels');
    expect(levels.status).toBe(200);
    expect(levels.body.xp).toBeGreaterThan(0);
    const owner = request.agent(app);
    expect((await login(owner, 'owner@boss.local', 'Seed-Password-1')).status).toBe(200);
    expect((await owner.get('/api/admin/ai-calls')).body.calls).toHaveLength(3);
    expect((await owner.get('/api/admin/ai-calls/status')).body).toMatchObject({
      enabled: false,
      live: false,
    });
  }, 120_000);
});

describe('runSeed KPI targets and team work (X-04 phase E)', () => {
  it('shows the owner seven KPI tiles with targets, and staff their own targets and tasks', async () => {
    const now = new Date('2026-12-14T07:30:00Z'); // 13:00 IST, day 14 of 31
    await runSeed(store, now, 'Seed-Password-1');
    const app = createApp({ env: testEnv(), clock: () => now });
    const as = async (email: string) => {
      const agent = request.agent(app);
      expect((await login(agent, email, 'Seed-Password-1')).status).toBe(200);
      return agent;
    };
    const owner = await as('owner@boss.local');

    const kpis = (await owner.get('/api/admin/analytics/kpis')).body;
    expect(kpis.month).toBe('2026-12');
    expect(kpis.tiles).toHaveLength(7);
    expect(kpis.tiles.every((t: { target: number | null }) => t.target !== null)).toBe(true);
    const tile = (k: string) => kpis.tiles.find((t: { kpi: string }) => t.kpi === k);
    expect(tile('revenue')).toMatchObject({ actual: 550000, target: 20000000, status: 'behind' });
    expect(tile('active_members').actual).toBeGreaterThan(0);
    expect((await owner.get('/api/admin/kpi-targets')).body.targets.revenue).toBe(20000000);

    const targets = (await owner.get('/api/admin/staff-targets')).body.targets;
    expect(targets).toHaveLength(4);
    expect((await owner.get('/api/admin/tasks')).body.tasks).toHaveLength(5);

    const rahul = await as('rahul@boss.local');
    const work = (await rahul.get('/api/staff/me/work')).body;
    expect(work.targets.map((t: { metric: string }) => t.metric).sort()).toEqual([
      'active_clients',
      'custom',
    ]);
    expect(work.targets.find((t: { metric: string }) => t.metric === 'custom').actual).toBe(2);
    expect(
      work.targets.find((t: { metric: string }) => t.metric === 'active_clients').actual,
    ).toBeGreaterThan(0);
    expect(work.tasks).toHaveLength(1);
    expect((await rahul.get('/api/staff/me/tasks/open-count')).body.count).toBe(1);

    const priya = await as('admin@boss.local');
    const mine = (await priya.get('/api/staff/me/work')).body;
    expect(mine.targets.map((t: { metric: string }) => t.metric).sort()).toEqual([
      'collections',
      'memberships_sold',
    ]);
    expect(mine.tasks).toHaveLength(3);
    expect(mine.tasks.filter((t: { overdue: boolean }) => t.overdue)).toHaveLength(1);
    expect((await priya.get('/api/staff/me/tasks/open-count')).body.count).toBe(2);
    expect((await priya.get('/api/admin/analytics/kpis')).status).toBe(403);
  }, 120_000);

  it("seeds Aarav's weekly measurements and every member's badges, silently (phase F)", async () => {
    const now = new Date('2026-12-18T04:30:00Z');
    await runSeed(store, now, 'Seed-Password-1');
    const aarav = (await User.findOne({ firstName: 'Aarav' }).lean())!;
    const rows = await BodyMeasurement.find({ memberId: aarav._id }).sort({ date: 1 }).lean();
    expect(rows).toHaveLength(12);
    expect([rows[0]!.date, rows[0]!.weightKg]).toEqual(['2026-09-29', 82.4]);
    expect([rows[11]!.date, rows[11]!.weightKg]).toEqual(['2026-12-15', 79.1]);
    const held = await BadgeAward.distinct('badgeId', { memberId: aarav._id });
    expect(held).toEqual(expect.arrayContaining(['first_visit', 'tracker_4w', 'down_2kg']));
    expect(await Notification.countDocuments({ type: 'badge_earned' })).toBe(0);
    const xp = await mongoose.connection.db!.collection('xp_events').countDocuments({
      memberId: aarav._id,
      source: 'badge',
    });
    expect(xp).toBeGreaterThan(0);

    const app = createApp({ env: testEnv(), clock: () => now });
    const agent = request.agent(app);
    expect((await login(agent, 'aarav@boss.local', 'Seed-Password-1')).status).toBe(200);
    const progress = await agent.get('/api/members/me/progress');
    expect(progress.status).toBe(200);
    expect(progress.body.weightChangeKg).toBe(-3.3);
    expect(progress.body.badges.earned).toBe(held.length);
    expect(hasPhoneLike(JSON.stringify(progress.body))).toBe(false);
  }, 120_000);
});
