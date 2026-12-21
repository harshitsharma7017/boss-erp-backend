import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { PUBLIC_ENQUIRY_CONSENT_VERSION } from './contract';
import { AuditLog } from './models/audit-log';
import { Absence } from './models/absence';
import { CallLog } from './models/call-log';
import { CallTranscript } from './models/call-transcript';
import { Inquiry } from './models/inquiry';
import { LeadMonthStat } from './models/lead-month-stat';
import { PublicEnquiryLimit } from './models/public-enquiry-limit';
import { User } from './models/user';
import { signGenericCall } from './services/calls/adapters/generic';
import { refreshXp } from './services/xp/refresh';
import { absentMember } from './test/absence-helpers';
import { assertNoPersonalData, assertNoPhone, hasPhoneLike } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { seedCheckIns, syncCheckInIndexes } from './test/checkin-helpers';
import { insertMembership, syncFinanceIndexes } from './test/finance-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { syncInquiryIndexes } from './test/inquiry-helpers';
import { send } from './test/roster-helpers';
import { XP_NOW, insertMeal, syncXpIndexes, xpDeps } from './test/xp-helpers';

type Agent = ReturnType<typeof request.agent>;
const SITE = 'https://bossfitness.example';
const SECRET = 'c'.repeat(32);
// 10:00 IST on 2026-12-18. Every call reads this clock, so the file does not depend on the real date.
const NOW = XP_NOW;
const clock = () => NOW;
const app = createApp({
  env: testEnv({
    PUBLIC_SITE_ORIGINS: SITE,
    CALLS_PROVIDER: 'generic',
    CALLS_WEBHOOK_SECRET: SECRET,
  }),
  clock,
});

/** Every route this work added behind a login: [method, path as written in the matrix, who may call]. */
const NEW_ROUTES: [string, string, string[]][] = [
  ['get', '/api/admin/club-settings', ['owner']],
  ['patch', '/api/admin/club-settings', ['owner']],
  ['get', '/api/members/me/water', ['member']],
  ['put', '/api/members/me/water/days/2026-12-18', ['member']],
  ['put', '/api/members/me/water/goal', ['member']],
  ['get', '/api/members/me/plan', ['member']],
  ['put', '/api/members/me/plan', ['member']],
  ['delete', '/api/members/me/plan', ['member']],
  ['get', '/api/members/me/levels', ['member']],
  ['get', '/api/admin/absences', ['owner', 'admin']],
  ['put', '/api/admin/absences/${ID}/contacted', ['owner', 'admin']],
  ['get', '/api/attendance/display-qr', ['owner', 'admin']],
  ['get', '/api/members/me/pass', ['member']],
  ['post', '/api/check-ins/pass-scan', ['owner', 'admin']],
  ['get', '/api/admin/ai-calls', ['owner', 'admin']],
  ['get', '/api/admin/ai-calls/status', ['owner', 'admin']],
  ['get', '/api/admin/ai-calls/settings', ['owner', 'admin']],
  ['patch', '/api/admin/ai-calls/settings', ['owner']],
  ['get', '/api/admin/ai-calls/${ID}/transcript', ['owner', 'admin']],
];

describe('RB-90: every new login route is in the RBAC matrix, none exempt from the phone sweep', () => {
  const source = readFileSync(join(__dirname, 'rbac-matrix.test.ts'), 'utf8').replace(/\s+/g, '');
  const roles = (r: string[]) => `[${r.map((x) => `'${x}'`).join(',')}]`;

  it.each(NEW_ROUTES)('%s %s', (method, path, allowed) => {
    const quote = path.includes('${') ? '`' : "'";
    const head = `{method:'${method}',path:${quote}${path}${quote},allowed:${roles(allowed)}`;
    const at = source.indexOf(head);
    expect(at, `missing in rbac-matrix.test.ts: ${head}`).toBeGreaterThanOrEqual(0);
    const entry = source.slice(at, source.indexOf('}', source.indexOf(',allowed:', at)) + 1);
    expect(entry).not.toContain('phoneOk');
  });

  it('the unauthenticated entrances are the only public routes added', () => {
    const files = ['public.ts', 'call-hooks.ts'];
    for (const f of files) {
      const text = readFileSync(join(__dirname, 'routes', f), 'utf8');
      expect(text).not.toMatch(/requireAuth|req\.user/);
    }
  });
});

describe('RB-91 and RB-92: no phone or personal data in any new GET, or in any audit row', () => {
  let owner: Agent;
  let admin: Agent;
  let member: Agent;
  let memberId: string;
  const GREETING = 'Welcome to BOSS Fitness, this is an AI assistant and the call is recorded.';
  const MESSAGE = 'Do you have a ladies batch near Sector 9';

  beforeAll(async () => {
    await connectTestDb();
    await Promise.all([
      syncInquiryIndexes(),
      syncCheckInIndexes(),
      syncFinanceIndexes(),
      syncXpIndexes(),
      Absence.syncIndexes(),
      LeadMonthStat.syncIndexes(),
      PublicEnquiryLimit.syncIndexes(),
      CallLog.syncIndexes(),
      CallTranscript.syncIndexes(),
    ]);
    await createUser('owner');
    await createUser('admin');
    const m = await createUser('member', { firstName: 'Aarav', phone: '+919000771099' });
    memberId = String(m._id);
    await insertMembership(memberId, '2027-01-31', { startDate: '2026-11-01' });
    owner = await loginAs(app, 'owner');
    admin = await loginAs(app, 'admin');
    member = await loginAs(app, 'member');
  });
  afterAll(closeTestDb);

  it('populates every feature, then scans every new GET and every audit row', async () => {
    // Water, plan, XP, pass and display QR.
    expect(
      (await send(member, 'put', '/api/members/me/water/days/2026-12-18', { ml: 1500 })).status,
    ).toBe(200);
    expect((await send(member, 'put', '/api/members/me/water/goal', { goalMl: 3000 })).status).toBe(
      200,
    );
    expect(
      (
        await send(member, 'put', '/api/members/me/plan', {
          goal: 'build_muscle',
          days: 4,
          level: 'beginner',
          mode: 'gym',
          food: 'veg',
        })
      ).status,
    ).toBe(200);
    await insertMeal(memberId, '2026-12-18');
    await seedCheckIns(memberId, ['2026-12-16', '2026-12-17']);
    const { deps } = xpDeps();
    await refreshXp(memberId, NOW, deps);

    // Absence: one member away, marked as contacted (audited).
    const kabir = await absentMember('Kabir', { start: '2026-11-01', end: '2027-01-31' });
    await seedCheckIns(kabir.id, ['2026-12-10']);
    expect(
      (await send(admin, 'put', `/api/admin/absences/${kabir.id}/contacted`, { contacted: true }))
        .status,
    ).toBe(200);

    // Club settings and AI-call settings (audited), a website enquiry and a call that files a lead.
    expect(
      (await send(owner, 'patch', '/api/admin/club-settings', { leaderboardNames: false })).status,
    ).toBe(200);
    expect(
      (
        await send(owner, 'patch', '/api/admin/ai-calls/settings', {
          enabled: true,
          greeting: GREETING,
        })
      ).status,
    ).toBe(200);
    const token = (await request(app).get('/api/public/enquiries/form-token').set('Origin', SITE))
      .body.token as string;
    const later = createApp({
      env: testEnv({ PUBLIC_SITE_ORIGINS: SITE }),
      clock: () => new Date(NOW.getTime() + 10_000),
    });
    const enquiry = await request(later).post('/api/public/enquiries').set('Origin', SITE).send({
      name: 'Asha Verma',
      mobile: '9000771031',
      message: MESSAGE,
      consent: true,
      consentVersion: PUBLIC_ENQUIRY_CONSENT_VERSION,
      formToken: token,
    });
    expect(enquiry.status).toBe(202);
    const raw = JSON.stringify({
      event: 'call.completed',
      callId: 'rb91-1',
      startedAt: '2026-12-18T04:00:00Z',
      endedAt: null,
      durationSec: 80,
      from: '+919000771032',
      language: 'en',
      classification: 'genuine',
      summary: 'Asked about timings',
      lead: { name: 'Ananya Rao', notes: 'Prefers evenings' },
      transcript: [{ from: 'caller', text: 'Hello' }],
    });
    const ts = String(Math.floor(NOW.getTime() / 1000));
    const hook = await request(app)
      .post('/api/hooks/calls/generic')
      .set('Content-Type', 'application/json')
      .set('X-Boss-Timestamp', ts)
      .set('X-Boss-Signature', signGenericCall(SECRET, ts, Buffer.from(raw)))
      .send(raw);
    expect(hook.status).toBe(202);
    const callId = String((await CallLog.findOne({}).lean())!._id);
    expect(await Inquiry.countDocuments({ origin: { $in: ['website', 'ai_call'] } })).toBe(2);

    // RB-91: every new GET, with data in place.
    const gets: [Agent, string][] = [
      [owner, '/api/admin/club-settings'],
      [member, '/api/members/me/water'],
      [member, '/api/members/me/plan'],
      [member, '/api/members/me/levels'],
      [admin, '/api/admin/absences'],
      [admin, '/api/attendance/display-qr'],
      [member, '/api/members/me/pass'],
      [admin, '/api/admin/ai-calls'],
      [admin, '/api/admin/ai-calls/status'],
      [admin, '/api/admin/ai-calls/settings'],
      [admin, `/api/admin/ai-calls/${callId}/transcript`],
      [owner, '/api/admin/ai-calls?view=leads'],
    ];
    for (const [agent, path] of gets) {
      const res = await agent.get(path);
      expect(res.status, path).toBe(200);
      assertNoPhone(res.body, path);
      assertNoPersonalData(res.body, { path, allowKeys: ['gender'] });
    }
    const form = await request(app).get('/api/public/enquiries/form-token').set('Origin', SITE);
    assertNoPhone(form.body);
    assertNoPhone(enquiry.body);
    assertNoPhone(hook.body);

    // RB-92: nothing personal in any audit row these features wrote.
    const rows = await AuditLog.find({}).lean();
    const actions = rows.map((r) => r.action).sort();
    expect(actions).toEqual(
      [
        'absence.contact',
        'call_settings.update',
        'club_settings.update',
        'inquiry.create',
        'inquiry.create',
      ].sort(),
    );
    const text = JSON.stringify(rows);
    expect(hasPhoneLike(text)).toBe(false);
    for (const secret of [
      'Asha',
      'Verma',
      'Ananya',
      'Rao',
      'Kabir',
      'Aarav',
      '@',
      'Welcome',
      GREETING,
      MESSAGE,
      'ladies',
      'Prefers',
      'timings',
      '9000771031',
      '9000771032',
    ]) {
      expect(text, `audit holds ${secret}`).not.toContain(secret);
    }
    expect(await User.countDocuments({ passRef: { $exists: true } })).toBeGreaterThan(0);
  });
});
