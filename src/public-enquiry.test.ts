import { pino } from 'pino';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import {
  enquiryFormTokenSchema,
  publicEnquiryAcceptedSchema,
  PUBLIC_ENQUIRY_CONSENT_VERSION,
} from './contract';
import { SYSTEM_ACTORS } from './domain/inquiries/system-actors';
import { leadSuppressionKey, suppressionDigest } from './lib/lead-suppression';
import { AuditLog } from './models/audit-log';
import { Inquiry } from './models/inquiry';
import { LeadMonthStat } from './models/lead-month-stat';
import { LeadSuppression } from './models/lead-suppression';
import { PublicEnquiryLimit } from './models/public-enquiry-limit';
import { User } from './models/user';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { INQUIRY_NOW, seedInquiry, syncInquiryIndexes } from './test/inquiry-helpers';

const SITE = 'https://bossfitness.example';
const MOBILE = '9000770001';
const PHONE = `+91${MOBILE}`;
const logLines: string[] = [];
const logger = pino({ level: 'trace' }, { write: (l: string) => void logLines.push(l) });
let now = INQUIRY_NOW;

const appFor = (extra: Record<string, string | undefined> = { PUBLIC_SITE_ORIGINS: SITE }) =>
  createApp({ env: testEnv(extra), logger, clock: () => now });

async function tokenFrom(app: ReturnType<typeof appFor>) {
  const res = await request(app).get('/api/public/enquiries/form-token').set('Origin', SITE);
  expect(res.status).toBe(200);
  return enquiryFormTokenSchema.parse(res.body).token;
}
const advance = (seconds: number) => (now = new Date(now.getTime() + seconds * 1000));
const body = (token: string, over: Record<string, unknown> = {}) => ({
  name: 'Asha Verma',
  mobile: MOBILE,
  goal: 'fat_loss',
  time: 'evening',
  message: 'Do you have a ladies batch?',
  consent: true,
  consentVersion: PUBLIC_ENQUIRY_CONSENT_VERSION,
  formToken: token,
  ...over,
});
const post = (app: ReturnType<typeof appFor>, b: unknown, origin: string | null = SITE) => {
  const r = request(app).post('/api/public/enquiries');
  return (origin ? r.set('Origin', origin) : r).send(b as object);
};
/** A fresh form: token issued now, the clock moved past the 3 s minimum. */
async function readyForm(app: ReturnType<typeof appFor>) {
  const token = await tokenFrom(app);
  advance(5);
  return token;
}
const counts = async () => ({
  inquiries: await Inquiry.countDocuments(),
  stats: await LeadMonthStat.countDocuments(),
});

beforeAll(async () => {
  await connectTestDb();
  await syncInquiryIndexes();
  await Promise.all([LeadMonthStat.syncIndexes(), PublicEnquiryLimit.syncIndexes()]);
});
afterAll(closeTestDb);
beforeEach(async () => {
  now = INQUIRY_NOW;
  logLines.length = 0;
  await Promise.all([
    Inquiry.deleteMany({}),
    LeadMonthStat.deleteMany({}),
    LeadSuppression.deleteMany({}),
    PublicEnquiryLimit.deleteMany({}),
    AuditLog.deleteMany({}),
    User.deleteMany({}),
  ]);
});
afterEach(() => vi.restoreAllMocks());

describe('RB-50: off unless PUBLIC_SITE_ORIGINS is set', () => {
  it('answers 404 to the token, the POST and a preflight', async () => {
    const app = appFor({});
    expect((await request(app).get('/api/public/enquiries/form-token')).status).toBe(404);
    expect((await post(app, body('x'))).status).toBe(404);
    expect((await request(app).options('/api/public/enquiries').set('Origin', SITE)).status).toBe(
      404,
    );
    expect(await Inquiry.countDocuments()).toBe(0);
  });
});

describe('RB-51: a valid enquiry', () => {
  it('creates a due-today website inquiry with consent, a counter and a sparse audit row', async () => {
    const app = appFor();
    const res = await post(app, body(await readyForm(app)));
    expect(res.status).toBe(202);
    expect(publicEnquiryAcceptedSchema.parse(res.body)).toEqual({ status: 'received' });
    const row = (await Inquiry.findOne({}).lean())!;
    expect(row).toMatchObject({
      phone: PHONE,
      source: 'website',
      origin: 'website',
      goal: 'fat_loss',
      preferredTime: 'evening',
      status: 'new',
      open: true,
    });
    expect(row.followUpOn!.toISOString().slice(0, 10)).toBe('2026-12-16');
    expect(row.consent!.version).toBe(PUBLIC_ENQUIRY_CONSENT_VERSION);
    expect(row.consent!.at.toISOString()).toBe(now.toISOString());
    const stat = (await LeadMonthStat.findOne({}).lean())!;
    expect(stat.created).toBe(1);
    const audit = await AuditLog.find({}).lean();
    expect(audit).toHaveLength(1);
    expect(String(audit[0]!.actorId)).toBe(String(SYSTEM_ACTORS.website));
    expect(audit[0]!.after).toEqual({ source: 'website', origin: 'website' });
  });

  it('reads blank goal and time as absent', async () => {
    const app = appFor();
    const res = await post(app, body(await readyForm(app), { goal: '', time: '' }));
    expect(res.status).toBe(202);
    const row = (await Inquiry.findOne({}).lean())!;
    expect(row.goal ?? null).toBeNull();
    expect(row.preferredTime ?? null).toBeNull();
  });
});

describe('RB-52: the same 202 and nothing written', () => {
  const same = async (res: request.Response) => {
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ status: 'received' });
  };

  it('for an open inquiry: adds a follow-up, still one inquiry, no new counter', async () => {
    const open = await seedInquiry({ phone: PHONE, source: 'walk_in' });
    const app = appFor();
    await same(await post(app, body(await readyForm(app))));
    expect(await Inquiry.countDocuments()).toBe(1);
    expect(await LeadMonthStat.countDocuments()).toBe(0);
    const row = (await Inquiry.findById(open._id).lean())!;
    expect(row.followUps.map((f) => f.note)).toEqual(['Enquired again on the website']);
  });

  it('for a member mobile', async () => {
    await createUser('member', { phone: PHONE });
    const app = appFor();
    await same(await post(app, body(await readyForm(app))));
    expect(await counts()).toEqual({ inquiries: 0, stats: 0 });
  });

  it('for a suppressed mobile', async () => {
    const key = leadSuppressionKey(testEnv().SCAN_QR_SECRET);
    await LeadSuppression.create({ _id: suppressionDigest(key, 'phone', PHONE), at: now });
    const app = appFor();
    await same(await post(app, body(await readyForm(app))));
    expect(await counts()).toEqual({ inquiries: 0, stats: 0 });
  });

  it('for a filled honeypot', async () => {
    const app = appFor();
    await same(await post(app, body(await readyForm(app), { website: 'http://spam.example' })));
    expect(await counts()).toEqual({ inquiries: 0, stats: 0 });
  });

  it('for a form sent too fast, an expired token and a forged token', async () => {
    const app = appFor();
    const fast = await tokenFrom(app);
    await same(await post(app, body(fast))); // 0 s old
    advance(7200 + 10);
    await same(await post(app, body(fast))); // over 2 h old
    const fresh = await readyForm(app);
    await same(await post(app, body(`${fresh.slice(0, -1)}${fresh.endsWith('A') ? 'B' : 'A'}`)));
    await same(await post(app, body('not-a-token')));
    expect(await counts()).toEqual({ inquiries: 0, stats: 0 });
  });

  it('for the 4th enquiry from one mobile in a day, and counts again the next day', async () => {
    const app = appFor();
    for (let i = 0; i < 4; i++) await same(await post(app, body(await readyForm(app))));
    const row = (await Inquiry.findOne({}).lean())!;
    expect(await Inquiry.countDocuments()).toBe(1);
    expect(row.followUps).toHaveLength(2); // 1st created, 2nd and 3rd added notes, 4th dropped
    expect((await PublicEnquiryLimit.findOne({}).lean())!.count).toBe(4);
    expect(JSON.stringify(await PublicEnquiryLimit.find({}).lean())).not.toContain(MOBILE);
    advance(24 * 3600);
    await same(await post(app, body(await readyForm(app))));
    expect((await Inquiry.findOne({}).lean())!.followUps).toHaveLength(3);
  });
});

describe('RB-53: validation', () => {
  it.each([
    ['unknown key', { extra: 1 }],
    ['301-character message', { message: 'a'.repeat(301) }],
    ['consent false', { consent: false }],
    ['wrong consent version', { consentVersion: 'site-enquiry-v0' }],
    ['9-digit mobile', { mobile: '900077000' }],
    ['mobile with +91', { mobile: '+919000770001' }],
    ['empty name', { name: '   ' }],
    ['unknown goal', { goal: 'bulk' }],
  ])('400 for %s, naming paths only', async (_n, over) => {
    const app = appFor();
    const res = await post(app, body(await readyForm(app), over));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(JSON.stringify(res.body)).not.toContain('Asha');
    expect(JSON.stringify(res.body)).not.toContain(MOBILE);
    expect(await Inquiry.countDocuments()).toBe(0);
  });

  it('413 for a body over 4 kB', async () => {
    const app = appFor();
    const res = await post(app, body(await readyForm(app), { name: 'a'.repeat(5000) }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('payload_too_large');
  });

  it('400 for invalid JSON', async () => {
    const res = await request(appFor())
      .post('/api/public/enquiries')
      .set('Origin', SITE)
      .set('Content-Type', 'application/json')
      .send('{"name":');
    expect(res.status).toBe(400);
  });
});

describe('RB-54: CORS', () => {
  it('gives an allowed origin its headers and no credentials', async () => {
    const app = appFor();
    const res = await request(app).get('/api/public/enquiries/form-token').set('Origin', SITE);
    expect(res.headers['access-control-allow-origin']).toBe(SITE);
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('answers the preflight for the allowed origin only', async () => {
    const app = appFor();
    const ok = await request(app)
      .options('/api/public/enquiries')
      .set('Origin', SITE)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type');
    expect(ok.status).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe(SITE);
    expect(ok.headers['access-control-allow-credentials']).toBeUndefined();
    expect(ok.headers['access-control-allow-methods']).toBe('GET,POST');
    const bad = await request(app)
      .options('/api/public/enquiries')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('gives an unlisted origin no headers and a 403 on POST; a missing Origin is 403 too', async () => {
    const app = appFor();
    const token = await readyForm(app);
    const bad = await post(app, body(token), 'https://evil.example');
    expect(bad.status).toBe(403);
    expect(bad.body.error.code).toBe('origin_not_allowed');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
    expect((await post(app, body(token), null)).status).toBe(403);
    expect(await Inquiry.countDocuments()).toBe(0);
  });
});

describe('RB-55: no cookies, no CSRF, no session', () => {
  it('sets no cookie and needs no CSRF header', async () => {
    const app = appFor();
    const tokenRes = await request(app).get('/api/public/enquiries/form-token').set('Origin', SITE);
    expect(tokenRes.headers['set-cookie']).toBeUndefined();
    advance(5);
    const res = await post(app, body(tokenRes.body.token));
    expect(res.status).toBe(202);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('ignores a session cookie sent along', async () => {
    await createUser('admin');
    const app = appFor();
    const admin = await loginAs(app, 'admin');
    const token = await readyForm(app);
    const res = await admin.post('/api/public/enquiries').set('Origin', SITE).send(body(token));
    expect(res.status).toBe(202);
    const row = (await Inquiry.findOne({}).lean())!;
    expect(row.origin).toBe('website');
    expect(String(row.createdBy)).toBe(String(SYSTEM_ACTORS.website));
  });
});

describe('RB-56: per-IP limits', () => {
  it('answers 429 to the 6th POST from one IP in 15 minutes', async () => {
    const app = appFor();
    const token = await readyForm(app);
    for (let i = 0; i < 5; i++) expect((await post(app, body(token))).status).toBe(202);
    const sixth = await post(app, body(token));
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe('rate_limited');
  });

  it('limits the form token to 30 per 15 minutes', async () => {
    const app = appFor();
    for (let i = 0; i < 30; i++) {
      expect((await request(app).get('/api/public/enquiries/form-token')).status).toBe(200);
    }
    expect((await request(app).get('/api/public/enquiries/form-token')).status).toBe(429);
  });

  it('separates clients by X-Forwarded-For when TRUST_PROXY=1', async () => {
    const app = appFor({ PUBLIC_SITE_ORIGINS: SITE, TRUST_PROXY: '1' });
    const token = await readyForm(app);
    const as = (ip: string) =>
      request(app)
        .post('/api/public/enquiries')
        .set('Origin', SITE)
        .set('X-Forwarded-For', ip)
        .send(body(token, { mobile: '9000770009' }));
    for (let i = 0; i < 5; i++) expect((await as('203.0.113.7')).status).toBe(202);
    expect((await as('203.0.113.7')).status).toBe(429);
    expect((await as('203.0.113.8')).status).toBe(202);
  });
});

describe('RB-57: nothing personal is logged', () => {
  const personal = ['Asha', 'Verma', MOBILE, 'ladies batch'];
  const clean = () => {
    const all = logLines.join('\n');
    for (const p of personal) expect(all).not.toContain(p);
  };

  it('on success, a drop and a validation error', async () => {
    const app = appFor();
    await post(app, body(await readyForm(app)));
    await post(app, body(await readyForm(app), { website: 'x' }));
    await post(app, body(await readyForm(app), { mobile: '1' }));
    expect(logLines.length).toBeGreaterThan(0);
    clean();
  });

  it('on a forced duplicate-key error that names the phone', async () => {
    vi.spyOn(Inquiry, 'create').mockRejectedValue(
      new Error(`E11000 duplicate key error { phone: "${PHONE}", name: "Asha Verma" }`),
    );
    const app = appFor();
    const res = await post(app, body(await readyForm(app)));
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain(MOBILE);
    expect(logLines.some((l) => l.includes('system inquiry failed'))).toBe(true);
    clean();
  });
});
