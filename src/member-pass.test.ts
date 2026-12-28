import { TEST_GYM_ID } from './test/gym-scope';
import { Types } from 'mongoose';
import { Writable } from 'node:stream';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { memberPassSchema, passScanResultSchema } from './contract';
import { makeMemberPass, makeStaffQr } from './lib/qr';
import { CheckIn } from './models/check-in';
import { CheckInStats } from './models/check-in-stats';
import { ClubSettingsModel } from './models/club-settings';
import { Membership } from './models/membership';
import { User } from './models/user';
import { XpStats } from './models/xp-stats';
import { assertNoPersonalData, assertNoPhone } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { syncCheckInIndexes } from './test/checkin-helpers';
import { insertMembership, syncFinanceIndexes } from './test/finance-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';
import { syncXpIndexes } from './test/xp-helpers';

// XP from check-ins and meals is checked on its own here; badges (and their +50 XP) have their own
// tests in badges.test.ts, so the badge hook is a no-op in this file.
vi.mock('./services/progress/badges', () => ({ afterBadges: () => async () => undefined }));

type Agent = ReturnType<typeof request.agent>;
const env = testEnv();
const s = env.SCAN_QR_SECRET;
const loc = env.SCAN_LOCATION_ID;
// 10:00 IST on 2026-12-18; a step boundary, so +29 s and +30 s are the same and the next code.
let now = new Date('2026-12-18T04:30:00Z');
const logLines: string[] = [];
const logger = pino(
  { level: 'trace' },
  new Writable({
    write(chunk, _enc, cb) {
      logLines.push(String(chunk));
      cb();
    },
  }),
);
let app: ReturnType<typeof createApp>;
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let member: Agent;
let memberId: string;
let adminId: string;

const getPass = async () => memberPassSchema.parse((await member.get('/api/members/me/pass')).body);
const scan = (qr: string, agent = admin) => send(agent, 'post', '/api/check-ins/pass-scan', { qr });
const passRefOf = async (id = memberId) =>
  (await User.findById(id, { passRef: 1 }).select('+passRef').lean())!.passRef!;

beforeAll(async () => {
  await connectTestDb();
  await syncCheckInIndexes();
  await syncFinanceIndexes();
  await syncXpIndexes();
  await User.syncIndexes();
  await createUser('owner');
  adminId = String((await createUser('admin')).id);
  await createUser('trainer');
  memberId = String((await createUser('member', { firstName: 'Aarav' })).id);
});
afterAll(closeTestDb);
beforeEach(async () => {
  now = new Date('2026-12-18T04:30:00Z');
  logLines.length = 0;
  await User.deleteMany({ email: 'other@boss.test' });
  await User.updateMany({}, { status: 'active', $unset: { passRef: 1 } });
  app = createApp({ env, clock: () => now, logger }); // fresh rate limits per test
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
  await Promise.all([
    CheckIn.deleteMany({}),
    CheckInStats.deleteMany({}),
    Membership.deleteMany({}),
    ClubSettingsModel.deleteMany({}),
    XpStats.deleteMany({}),
  ]);
  await insertMembership(memberId, '2027-02-28', { startDate: '2026-12-01' });
});

describe('GET /members/me/pass (RB-43)', () => {
  it('is a BOSS4 code holding the passRef and no user id, email or phone; never cached', async () => {
    const res = await member.get('/api/members/me/pass');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const pass = memberPassSchema.parse(res.body);
    const ref = await passRefOf();
    expect(ref).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(pass.payload.startsWith(`BOSS4.${loc}.${ref}.`)).toBe(true);
    expect(pass.payload).not.toContain(memberId);
    expect(pass.payload).not.toMatch(/@|\+91|[6-9]\d{9}/);
    expect(pass.svg).toContain('<svg');
    expect(pass.refreshAfterSeconds).toBe(20);
    assertNoPhone(res.body);
    assertNoPersonalData(res.body);
  });

  it('keeps the same passRef and rotates the code every 30 s', async () => {
    const a = await getPass();
    now = new Date(now.getTime() + 29_000);
    expect((await getPass()).payload).toBe(a.payload);
    now = new Date(now.getTime() + 1_000);
    const b = await getPass();
    expect(b.payload).not.toBe(a.payload);
    expect(b.payload.split('.')[2]).toBe(a.payload.split('.')[2]);
    expect(await User.countDocuments({ passRef: { $exists: true } })).toBe(1);
  });

  it('gives each member their own passRef, and none to a member who never asked', async () => {
    await createUser('member', { email: 'other@boss.test', firstName: 'Other', phone: null });
    const other = await loginAs(app, 'member', 'other@boss.test');
    expect(await User.countDocuments({ passRef: { $exists: true } })).toBe(0);
    await getPass();
    await other.get('/api/members/me/pass');
    const refs = (
      await User.find({ passRef: { $exists: true } }, { passRef: 1 })
        .select('+passRef')
        .lean()
    ).map((u) => u.passRef);
    expect(new Set(refs).size).toBe(2);
  });

  it('is 404 pass_disabled when the owner switches the pass off, and back on', async () => {
    await send(owner, 'patch', '/api/admin/club-settings', { memberPass: false });
    const res = await member.get('/api/members/me/pass');
    expect([res.status, res.body.error.code]).toEqual([404, 'pass_disabled']);
    await send(owner, 'patch', '/api/admin/club-settings', { memberPass: true });
    expect((await member.get('/api/members/me/pass')).status).toBe(200);
  });

  it('is member only, and limited to 10 a minute', async () => {
    for (const agent of [owner, admin, trainer]) {
      expect((await agent.get('/api/members/me/pass')).status).toBe(403);
    }
    expect((await request(app).get('/api/members/me/pass')).status).toBe(401);
    for (let i = 0; i < 10; i++)
      expect((await member.get('/api/members/me/pass')).status).toBe(200);
    const res = await member.get('/api/members/me/pass');
    expect([res.status, res.body.error.code]).toEqual([429, 'rate_limited']);
  });
});

describe('POST /check-ins/pass-scan, allowed entry (RB-44)', () => {
  it('records a pass check-in with the staff member, updates the streak and gives XP', async () => {
    const { payload } = await getPass();
    const res = await scan(payload);
    expect(res.status).toBe(201);
    const body = passScanResultSchema.parse(res.body);
    expect(body).toMatchObject({
      entry: 'allow',
      reason: null,
      member: { id: memberId, firstName: 'Aarav' },
      membership: {
        planName: 'Gym 3 months',
        modeName: 'Gym',
        endDate: '2027-02-28',
        state: 'active',
      },
      checkIn: { date: '2026-12-18', at: now.toISOString() },
      alreadyCheckedIn: false,
    });
    const row = (await CheckIn.findOne({ memberId }).lean())!;
    expect(row).toMatchObject({ source: 'pass', date: '2026-12-18' });
    expect(String(row.recordedBy)).toBe(adminId);
    const stats = (await CheckInStats.findOne({ memberId }).lean())!;
    expect([stats.total, stats.runLastDate]).toEqual([1, '2026-12-18']);
    expect((await XpStats.findOne({ memberId }).lean())!.total).toBe(20);
    assertNoPhone(res.body);
    assertNoPersonalData(res.body);
  });

  it('a second scan the same day is alreadyCheckedIn and adds nothing', async () => {
    const { payload } = await getPass();
    await scan(payload);
    now = new Date(now.getTime() + 20_000);
    const again = await scan((await getPass()).payload);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ entry: 'allow', alreadyCheckedIn: true });
    expect(again.body.checkIn.at).toBe('2026-12-18T04:30:00.000Z');
    expect(await CheckIn.countDocuments({})).toBe(1);
    expect((await XpStats.findOne({ memberId }).lean())!.total).toBe(20);
  });

  it('owner may scan too, and a member who already used the desk code stands as desk', async () => {
    await CheckIn.create({ memberId, date: '2026-12-18', at: new Date('2026-12-18T03:40:00Z') });
    const res = await scan((await getPass()).payload, owner);
    expect(res.body).toMatchObject({ entry: 'allow', alreadyCheckedIn: true });
    expect((await CheckIn.findOne({ memberId }).lean())!.source).toBe('desk');
  });

  it('a member with only a desk check-in reads as source desk (existing rows have no source)', async () => {
    await CheckIn.collection.insertOne({
      gymId: new Types.ObjectId(TEST_GYM_ID), // raw insert: no gym plugin
      memberId: (await User.findById(memberId))!._id,
      date: '2026-12-10',
      at: new Date('2026-12-10T04:00:00Z'),
      voidedAt: null,
      voidedBy: null,
      createdAt: new Date(),
    });
    expect((await CheckIn.findOne({ date: '2026-12-10' }).lean())!.source ?? 'desk').toBe('desk');
    expect((await CheckIn.findOne({ date: '2026-12-10' }))!.source).toBe('desk');
  });
});

describe('POST /check-ins/pass-scan, denied and refused (RB-45)', () => {
  const denyCases: [string, () => Promise<void>, string][] = [
    [
      'an expired membership',
      async () => {
        await Membership.deleteMany({});
        await insertMembership(memberId, '2026-12-17', { startDate: '2026-09-01' });
      },
      'no_active_membership',
    ],
    [
      'an upcoming membership',
      async () => {
        await Membership.deleteMany({});
        await insertMembership(memberId, '2027-03-18', { startDate: '2026-12-19' });
      },
      'no_active_membership',
    ],
    [
      'a voided membership',
      async () => {
        await Membership.updateMany({}, { voidedAt: new Date() });
      },
      'no_active_membership',
    ],
    [
      'no membership at all',
      async () => {
        await Membership.deleteMany({});
      },
      'no_active_membership',
    ],
    [
      'a suspended member',
      async () => {
        await User.updateOne({ _id: memberId }, { status: 'suspended' });
      },
      'suspended',
    ],
  ];
  for (const [name, arrange, reason] of denyCases) {
    it(`denies ${name} and records no check-in`, async () => {
      const { payload } = await getPass();
      await arrange();
      const res = await scan(payload);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        entry: 'deny',
        reason,
        checkIn: null,
        alreadyCheckedIn: false,
      });
      expect(res.body.member).toEqual({ id: memberId, firstName: 'Aarav' });
      expect(await CheckIn.countDocuments({})).toBe(0);
      expect(await CheckInStats.countDocuments({})).toBe(0);
    });
  }

  it('the last day of a membership is still allowed, the day after is denied', async () => {
    await Membership.deleteMany({});
    await insertMembership(memberId, '2026-12-18', { startDate: '2026-09-20' });
    const { payload } = await getPass();
    expect((await scan(payload)).body.entry).toBe('allow');
    await CheckIn.deleteMany({});
    now = new Date('2026-12-18T18:31:00Z'); // 00:01 IST on the 19th
    const next = await scan((await getPass()).payload);
    expect(next.body).toMatchObject({ entry: 'deny', reason: 'no_active_membership' });
  });

  it('an expired pass gives 400 pass_expired, a tampered one 400 invalid_pass', async () => {
    const { payload } = await getPass();
    now = new Date(now.getTime() + 60_000);
    const old = await scan(payload);
    expect([old.status, old.body.error.code]).toEqual([400, 'pass_expired']);
    now = new Date(now.getTime() - 60_000);
    const tampered = await scan(payload.slice(0, -1) + (payload.endsWith('A') ? 'B' : 'A'));
    expect([tampered.status, tampered.body.error.code]).toEqual([400, 'invalid_pass']);
    // Other codes and junk are invalid passes.
    for (const qr of [makeStaffQr(s, loc, now).payload, 'BOSS4.x', 'hello']) {
      expect((await scan(qr)).body.error.code).toBe('invalid_pass');
    }
    expect(await CheckIn.countDocuments({})).toBe(0);
  });

  it('a validly signed pass whose passRef belongs to nobody is invalid_pass', async () => {
    const ghost = makeMemberPass(s, loc, 'Zz9_-aaaaaaaaaaaa', now).payload;
    expect((await scan(ghost)).body.error.code).toBe('invalid_pass');
  });

  it('with the pass switched off, a scan gives 409 pass_disabled', async () => {
    const { payload } = await getPass();
    await send(owner, 'patch', '/api/admin/club-settings', { memberPass: false });
    const res = await scan(payload);
    expect([res.status, res.body.error.code]).toEqual([409, 'pass_disabled']);
    expect(await CheckIn.countDocuments({})).toBe(0);
  });
});

describe('who may scan, and how often (RB-46)', () => {
  it('trainer and member get 403, anonymous 401', async () => {
    const { payload } = await getPass();
    for (const agent of [trainer, member]) expect((await scan(payload, agent)).status).toBe(403);
    const anon = request.agent(app);
    const token = (await anon.get('/api/auth/csrf')).body.csrfToken;
    const res = await anon
      .post('/api/check-ins/pass-scan')
      .set('X-CSRF-Token', token)
      .send({ qr: payload });
    expect(res.status).toBe(401);
    expect(await CheckIn.countDocuments({})).toBe(0);
  });

  it('the 61st scan in a minute gets 429, per staff user', async () => {
    for (let i = 0; i < 60; i++) expect((await scan('BOSS4.junk')).status).toBe(400);
    const res = await scan('BOSS4.junk');
    expect([res.status, res.body.error.code]).toEqual([429, 'rate_limited']);
    // Another staff member has their own budget.
    expect((await scan('BOSS4.junk', owner)).status).toBe(400);
  });

  it('refuses an empty or oversized body with 400', async () => {
    expect((await send(admin, 'post', '/api/check-ins/pass-scan', {})).status).toBe(400);
    expect((await scan('x'.repeat(201))).status).toBe(400);
  });
});

describe('codes are never logged (RB-48)', () => {
  it('no log line holds a BOSS3 or BOSS4 string, whatever the outcome', async () => {
    const pass = (await getPass()).payload;
    await scan(pass);
    await scan(pass.slice(0, -1) + 'x');
    now = new Date(now.getTime() + 120_000);
    await scan(pass); // expired
    await send(member, 'post', '/api/check-ins', { qr: makeStaffQr(s, loc, now).payload });
    await send(member, 'post', '/api/check-ins', { qr: pass });
    await send(trainer, 'post', '/api/attendance/scan', { qr: makeStaffQr(s, loc, now).payload });
    await owner.get('/api/attendance/display-qr');
    const all = logLines.join('');
    expect(all.length).toBeGreaterThan(0); // the logger was live: it saw the requests
    expect(all).not.toMatch(/BOSS[34]/);
    expect(all).not.toContain(pass.split('.')[2]!);
  });
});
