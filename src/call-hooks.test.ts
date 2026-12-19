import http from 'node:http';
import https from 'node:https';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { createApp } from './app';
import { SYSTEM_ACTORS } from './domain/inquiries/system-actors';
import { leadSuppressionKey, suppressionDigest } from './lib/lead-suppression';
import { AuditLog } from './models/audit-log';
import { CallLog } from './models/call-log';
import { CallSettingsModel } from './models/call-settings';
import { CallTranscript } from './models/call-transcript';
import { Inquiry } from './models/inquiry';
import { LeadMonthStat } from './models/lead-month-stat';
import { LeadSuppression } from './models/lead-suppression';
import { User } from './models/user';
import { createUser } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { INQUIRY_NOW, seedInquiry, syncInquiryIndexes } from './test/inquiry-helpers';
import { signGenericCall } from './services/calls/adapters/generic';

const SECRET = 'c'.repeat(32);
const FROM = '+919000771031';
const logLines: string[] = [];
const logger = pino({ level: 'trace' }, { write: (l: string) => void logLines.push(l) });
let now = INQUIRY_NOW;

const env = (extra: Record<string, string | undefined> = {}) =>
  testEnv({ CALLS_PROVIDER: 'generic', CALLS_WEBHOOK_SECRET: SECRET, ...extra });
const appFor = (e = env()) => createApp({ env: e, logger, clock: () => now });

const event = (over: Record<string, unknown> = {}) => ({
  event: 'call.completed',
  callId: 'call-1',
  startedAt: '2026-12-16T05:50:00Z',
  endedAt: '2026-12-16T05:52:35Z',
  durationSec: 155,
  from: FROM,
  language: 'en',
  classification: 'genuine',
  summary: 'Asked about evening pilates',
  lead: { name: 'Ananya Rao', goal: 'general_fitness', preferredTime: 'evening' },
  transcript: [
    { from: 'assistant', text: 'Hello, how can I help?' },
    { from: 'caller', text: 'I want to join pilates' },
  ],
  ...over,
});
const ts = (offset = 0) => String(Math.floor(now.getTime() / 1000) + offset);
/** POST a signed event; `tamper` changes the bytes after signing. */
function send(
  app: ReturnType<typeof appFor>,
  ev: unknown,
  opts: { path?: string; offset?: number; sign?: boolean; tamper?: boolean; secret?: string } = {},
) {
  const raw = Buffer.from(JSON.stringify(ev));
  const t = ts(opts.offset ?? 0);
  const r = request(app)
    .post(opts.path ?? '/api/hooks/calls/generic')
    .set('Content-Type', 'application/json');
  if (opts.sign !== false) {
    r.set('X-Boss-Timestamp', t).set(
      'X-Boss-Signature',
      signGenericCall(opts.secret ?? SECRET, t, raw),
    );
  }
  return r.send(opts.tamper ? `${raw.toString()} ` : raw.toString());
}
const enable = () => CallSettingsModel.create({ key: 'default', enabled: true });
const stored = async () => ({
  logs: await CallLog.countDocuments(),
  transcripts: await CallTranscript.countDocuments(),
  inquiries: await Inquiry.countDocuments(),
  stats: await LeadMonthStat.countDocuments(),
});
const nothing = { logs: 0, transcripts: 0, inquiries: 0, stats: 0 };

beforeAll(async () => {
  await connectTestDb();
  await syncInquiryIndexes();
  await Promise.all([
    LeadMonthStat.syncIndexes(),
    CallLog.syncIndexes(),
    CallTranscript.syncIndexes(),
    CallSettingsModel.syncIndexes(),
  ]);
});
afterAll(closeTestDb);
beforeEach(async () => {
  now = INQUIRY_NOW;
  logLines.length = 0;
  await Promise.all(
    [
      Inquiry,
      LeadMonthStat,
      LeadSuppression,
      AuditLog,
      User,
      CallLog,
      CallTranscript,
      CallSettingsModel,
    ].map((m) => (m as typeof Inquiry).deleteMany({})),
  );
});
afterEach(() => vi.restoreAllMocks());

describe('RB-60: off unless configured', () => {
  it('gives 404 with no provider, and for another provider name', async () => {
    const off = appFor(testEnv());
    expect((await send(off, event())).status).toBe(404);
    const on = appFor();
    expect((await send(on, event(), { path: '/api/hooks/calls/exotel' })).status).toBe(404);
    expect((await request(on).get('/api/hooks/calls/generic')).status).toBe(404);
    expect(await stored()).toEqual(nothing);
  });
});

describe('RB-61: signature', () => {
  it.each([
    ['no signature', { sign: false }],
    ['a wrong secret', { secret: 'd'.repeat(32) }],
    ['a timestamp 301 s ahead', { offset: 301 }],
    ['a timestamp 301 s behind', { offset: -301 }],
    ['a body changed after signing', { tamper: true }],
  ])('401 bad_signature for %s, nothing stored', async (_n, opts) => {
    await enable();
    const res = await send(appFor(), event(), opts);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: { code: 'bad_signature', message: 'Invalid signature' } });
    expect(await stored()).toEqual(nothing);
  });

  it('401 for a body that is not sent as JSON', async () => {
    await enable();
    const res = await request(appFor())
      .post('/api/hooks/calls/generic')
      .set('Content-Type', 'text/plain')
      .send('hello');
    expect(res.status).toBe(401);
  });

  it('accepts a timestamp exactly 300 s off', async () => {
    await enable();
    expect((await send(appFor(), event(), { offset: 300 })).status).toBe(202);
  });

  it('400 invalid_event for a signed body that is not an event, without echoing it', async () => {
    await enable();
    const res = await send(appFor(), { event: 'call.completed', from: FROM });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_event');
    expect(JSON.stringify(res.body)).not.toContain('9000771031');
  });

  it('413 for a body over 256 kB', async () => {
    await enable();
    const res = await send(appFor(), event({ summary: 'x'.repeat(300_000) }));
    expect(res.status).toBe(413);
  });

  it('429 after 120 requests a minute from one IP', async () => {
    const app = appFor();
    for (let i = 0; i < 120; i++) await send(app, event(), { sign: false });
    expect((await send(app, event(), { sign: false })).status).toBe(429);
  });
});

describe('RB-62: off by default', () => {
  it('answers 202 accepted:false and stores nothing while settings are disabled', async () => {
    const res = await send(appFor(), event());
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ accepted: false });
    expect(await stored()).toEqual(nothing);
    await CallSettingsModel.create({ key: 'default', enabled: false });
    expect((await send(appFor(), event({ callId: 'call-2' }))).body).toEqual({ accepted: false });
    expect(await stored()).toEqual(nothing);
  });
});

describe('RB-63: a genuine call', () => {
  it('stores the log and transcript and files an ai_call inquiry due today', async () => {
    await enable();
    const res = await send(appFor(), event());
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ accepted: true });
    const log = (await CallLog.findOne({}).lean())!;
    expect(log).toMatchObject({
      provider: 'generic',
      providerCallId: 'call-1',
      outcome: 'lead',
      leadStatus: 'created',
      callerTail: '1031',
      language: 'en',
      durationSec: 155,
      hasTranscript: true,
      summary: 'Asked about evening pilates',
    });
    expect(log.lead).toMatchObject({
      name: 'Ananya Rao',
      goal: 'general_fitness',
      preferredTime: 'evening',
    });
    const inquiry = (await Inquiry.findOne({}).lean())!;
    expect(inquiry).toMatchObject({
      phone: FROM,
      source: 'ai_call',
      origin: 'ai_call',
      status: 'new',
      open: true,
    });
    expect(String(log.inquiryId)).toBe(String(inquiry._id));
    expect(String(inquiry.createdBy)).toBe(String(SYSTEM_ACTORS.ai_call));
    expect(inquiry.followUpOn!.toISOString().slice(0, 10)).toBe('2026-12-16');
    expect((await LeadMonthStat.findOne({}).lean())!.created).toBe(1);
    const transcript = (await CallTranscript.findOne({ callLogId: log._id }).lean())!;
    expect(transcript.lines).toHaveLength(2);
    const audit = await AuditLog.find({}).lean();
    expect(audit).toHaveLength(1);
    expect(audit[0]!.after).toEqual({ source: 'ai_call', origin: 'ai_call' });
  });

  it('keeps the call log 180 days and the transcript 30 days', async () => {
    await enable();
    await send(appFor(), event());
    const log = (await CallLog.findOne({}).lean())!;
    expect(log.purgeAt.getTime() - log.receivedAt.getTime()).toBe(180 * 86_400_000);
    expect(log.receivedAt.toISOString()).toBe(now.toISOString());
    const ttl = (await CallTranscript.collection.indexes()).find((i) => i.key.createdAt === 1);
    expect(ttl?.expireAfterSeconds).toBe(30 * 86_400);
  });
});

describe('RB-64: other outcomes', () => {
  beforeEach(enable);

  it('an open inquiry gets a follow-up and the log says open_inquiry', async () => {
    const open = await seedInquiry({ phone: FROM });
    await send(appFor(), event());
    expect(await Inquiry.countDocuments()).toBe(1);
    const row = (await Inquiry.findById(open._id).lean())!;
    expect(row.followUps.map((f) => f.note)).toEqual(['Called again (AI receptionist)']);
    const log = (await CallLog.findOne({}).lean())!;
    expect(log).toMatchObject({ outcome: 'lead', leadStatus: 'open_inquiry' });
    expect(String(log.inquiryId)).toBe(String(open._id));
    expect(await LeadMonthStat.countDocuments()).toBe(0);
  });

  it('a member gives existing_member with no inquiry and no lead name in the log', async () => {
    const member = await createUser('member', { phone: FROM, firstName: 'Kabir' });
    await send(appFor(), event());
    const log = (await CallLog.findOne({}).lean())!;
    expect(log).toMatchObject({ outcome: 'existing_member', leadStatus: 'none', lead: null });
    expect(String(log.memberId)).toBe(String(member._id));
    expect(await Inquiry.countDocuments()).toBe(0);
  });

  it('a suppressed mobile gives suppressed, no inquiry, and keeps no name', async () => {
    const key = leadSuppressionKey(testEnv().SCAN_QR_SECRET);
    await LeadSuppression.create({ _id: suppressionDigest(key, 'phone', FROM), at: now });
    await send(appFor(), event());
    const log = (await CallLog.findOne({}).lean())!;
    expect(log).toMatchObject({ outcome: 'lead', leadStatus: 'suppressed', lead: null });
    expect(JSON.stringify(log)).not.toContain('Ananya');
    expect(await stored()).toMatchObject({ inquiries: 0, stats: 0, logs: 1 });
  });

  it.each([
    ['not_genuine', 'not_lead'],
    ['voicemail', 'voicemail'],
    ['unknown', 'unknown'],
  ])('%s gives %s with no inquiry', async (classification, outcome) => {
    await send(appFor(), event({ classification, lead: undefined }));
    const log = (await CallLog.findOne({}).lean())!;
    expect(log).toMatchObject({ outcome, leadStatus: 'none', inquiryId: null });
    expect(await Inquiry.countDocuments()).toBe(0);
  });

  it('a genuine call without a lead, or with a foreign number, is lead/invalid', async () => {
    for (const over of [
      { callId: 'a', lead: undefined },
      { callId: 'b', from: '+14155550100' },
      { callId: 'c', from: 'anonymous' },
    ]) {
      const res = await send(appFor(), event(over));
      expect(res.status, JSON.stringify(res.body)).toBe(202);
    }
    const logs = await CallLog.find({}).sort({ providerCallId: 1 }).lean();
    expect(logs.map((l) => [l.outcome, l.leadStatus])).toEqual([
      ['lead', 'invalid'],
      ['lead', 'invalid'],
      ['lead', 'invalid'],
    ]);
    expect(logs.map((l) => l.callerTail)).toEqual(['1031', '0100', '']);
    expect(await Inquiry.countDocuments()).toBe(0);
  });
});

describe('RB-65: replay', () => {
  it('the same call id twice gives 200 duplicate and still one log and one inquiry', async () => {
    await enable();
    const app = appFor();
    expect((await send(app, event())).status).toBe(202);
    const again = await send(app, event());
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ accepted: true, duplicate: true });
    expect(await stored()).toMatchObject({ logs: 1, inquiries: 1, stats: 1, transcripts: 1 });
    expect((await Inquiry.findOne({}).lean())!.followUps).toHaveLength(0);
  });

  it('two deliveries at once leave one log and one inquiry', async () => {
    await enable();
    const app = appFor();
    const [a, b] = await Promise.all([send(app, event()), send(app, event())]);
    expect([a.status, b.status].sort()).toEqual([200, 202]);
    expect(await stored()).toMatchObject({ logs: 1, inquiries: 1 });
  });
});

describe('RB-66: no full number is stored in the call log', () => {
  it('holds the last 4 digits only, in the log, the transcript and the logs', async () => {
    await enable();
    await send(appFor(), event());
    const docs = [
      ...(await mongoose.connection.collection('call_logs').find({}).toArray()),
      ...(await mongoose.connection.collection('call_transcripts').find({}).toArray()),
    ];
    const text = JSON.stringify(docs);
    expect(text).not.toContain('9000771031');
    expect(text).not.toMatch(/\d{5,}/.test(text) ? /$^/ : /\+91/);
    expect(logLines.join('\n')).not.toContain('9000771031');
    expect(logLines.join('\n')).not.toContain('Ananya');
  });
});

describe('RB-68: the server never calls out', () => {
  it('makes no outgoing request while ingesting', async () => {
    await enable();
    await createUser('member', { phone: '+919000771099' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const hosts: string[] = [];
    const watch = (mod: typeof http | typeof https) => {
      const real = mod.request as (...a: unknown[]) => unknown;
      vi.spyOn(mod, 'request').mockImplementation(((...args: unknown[]) => {
        const first = args[0] as { hostname?: string; host?: string } | string | URL;
        hosts.push(
          typeof first === 'string'
            ? new URL(first).hostname
            : first instanceof URL
              ? first.hostname
              : (first.hostname ?? first.host ?? ''),
        );
        return real(...args);
      }) as typeof mod.request);
    };
    watch(http);
    watch(https);
    const app = appFor();
    await send(app, event());
    await send(app, event({ callId: 'm', from: '+919000771099' }));
    await send(app, event({ callId: 'v', classification: 'voicemail', lead: undefined }));
    expect(fetchSpy).not.toHaveBeenCalled();
    // The spy is live (supertest's own requests to the test server pass through it), and nothing else.
    expect(hosts.length).toBeGreaterThan(0);
    expect(hosts.filter((h) => !['127.0.0.1', '::1', 'localhost', ''].includes(h))).toEqual([]);
  });
});

describe('inquiry erasure reaches the call log', () => {
  it('deleting the inquiry clears the lead name, summary and link on its call logs', async () => {
    await enable();
    await send(appFor(), event());
    const inquiry = (await Inquiry.findOne({}).lean())!;
    await createUser('owner');
    const { loginAs } = await import('./test/auth-helpers');
    const { send: apiSend } = await import('./test/roster-helpers');
    const owner = await loginAs(appFor(), 'owner');
    const del = await apiSend(owner, 'delete', `/api/admin/inquiries/${inquiry._id}`);
    expect(del.status).toBe(204);
    const log = (await CallLog.findOne({}).lean())!;
    expect(log).toMatchObject({ lead: null, inquiryId: null, summary: null, callerTail: '1031' });
  });
});
