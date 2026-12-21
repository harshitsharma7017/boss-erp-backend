import type request from 'supertest';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import {
  callSettingsSchema,
  callsPageSchema,
  callStatusSchema,
  callTranscriptSchema,
  CALL_SETTINGS_DEFAULT,
  type CallRow,
} from './contract';
import { AuditLog } from './models/audit-log';
import { CallLog } from './models/call-log';
import { CallSettingsModel } from './models/call-settings';
import { CallTranscript } from './models/call-transcript';
import { assertNoPersonalData, assertNoPhone } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
const NOW = new Date('2026-12-18T05:00:00Z');
const app = createApp({
  env: testEnv({ CALLS_PROVIDER: 'generic', CALLS_WEBHOOK_SECRET: 'c'.repeat(32) }),
  clock: () => NOW,
});
const appOff = createApp({ env: testEnv(), clock: () => NOW });
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let member: Agent;
let kabirId: Types.ObjectId;

let n = 0;
const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
async function insertCall(over: Record<string, unknown> = {}, minutesAgo = ++n) {
  return CallLog.create({
    provider: 'generic',
    providerCallId: `call-${++n}-${minutesAgo}`,
    startedAt: at(minutesAgo),
    durationSec: 60,
    callerTail: '1031',
    language: 'en',
    outcome: 'not_lead',
    leadStatus: 'none',
    hasTranscript: false,
    receivedAt: at(minutesAgo),
    purgeAt: new Date(NOW.getTime() + 180 * 86_400_000),
    ...over,
  });
}
const page = (res: request.Response) => callsPageSchema.parse(res.body);

beforeAll(async () => {
  await connectTestDb();
  await Promise.all([CallLog.syncIndexes(), CallTranscript.syncIndexes()]);
  await createUser('owner');
  await createUser('admin');
  await createUser('trainer');
  kabirId = (await createUser('member', { firstName: 'Kabir', phone: '+919000771099' }))._id;
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  n = 0;
  await Promise.all([
    CallLog.deleteMany({}),
    CallTranscript.deleteMany({}),
    CallSettingsModel.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
});

describe('RB-67: the call list', () => {
  it('lists newest first with a masked caller, the lead, the linked inquiry and the member first name', async () => {
    const inquiryId = new Types.ObjectId();
    await insertCall(
      {
        outcome: 'lead',
        leadStatus: 'created',
        inquiryId,
        lead: { name: 'Ananya Rao', goal: 'general_fitness', preferredTime: 'evening' },
        summary: 'Asked about pilates',
        hasTranscript: true,
      },
      5,
    );
    await insertCall({ outcome: 'existing_member', memberId: kabirId, callerTail: '7755' }, 3);
    await insertCall(
      { outcome: 'voicemail', callerTail: '', durationSec: null, language: null },
      1,
    );
    const res = await admin.get('/api/admin/ai-calls');
    expect(res.status).toBe(200);
    const body = page(res);
    expect(body.nextCursor).toBeNull();
    expect(body.calls.map((c) => c.outcome)).toEqual(['voicemail', 'existing_member', 'lead']);
    const [vm, ex, lead] = body.calls as [CallRow, CallRow, CallRow];
    expect(lead.callerMasked).toBe('+91 ••••• •1031');
    expect(lead).toMatchObject({
      leadStatus: 'created',
      inquiryId: String(inquiryId),
      summary: 'Asked about pilates',
      hasTranscript: true,
      lead: { name: 'Ananya Rao', goal: 'general_fitness', preferredTime: 'evening' },
      existingMember: null,
      at: at(5).toISOString(),
    });
    expect(ex.callerMasked).toBe('+91 ••••• •7755');
    expect(ex.existingMember).toEqual({ firstName: 'Kabir' });
    expect(vm.callerMasked).toBe('+91 ••••• •••••');
    expect(vm.durationSec).toBeNull();
  });

  it('filters leads and not_leads', async () => {
    await insertCall({ outcome: 'lead', leadStatus: 'created' });
    await insertCall({ outcome: 'not_lead' });
    await insertCall({ outcome: 'voicemail' });
    await insertCall({ outcome: 'existing_member', memberId: kabirId });
    const leads = page(await admin.get('/api/admin/ai-calls?view=leads'));
    expect(leads.calls.map((c) => c.outcome)).toEqual(['lead']);
    const rest = page(await admin.get('/api/admin/ai-calls?view=not_leads'));
    expect(rest.calls.map((c) => c.outcome).sort()).toEqual([
      'existing_member',
      'not_lead',
      'voicemail',
    ]);
    expect((await admin.get('/api/admin/ai-calls?view=other')).status).toBe(400);
  });

  it('pages 20 at a time, newest first, with no gap or repeat across a tie', async () => {
    for (let i = 1; i <= 45; i++) await insertCall({}, i < 4 ? 1 : i); // three calls share a minute
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res: request.Response = await admin.get(
        `/api/admin/ai-calls${cursor ? `?cursor=${cursor}` : ''}`,
      );
      expect(res.status).toBe(200);
      const body = page(res);
      expect(body.calls.length).toBeLessThanOrEqual(20);
      seen.push(...body.calls.map((c) => c.id));
      cursor = body.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(45);
    expect(new Set(seen).size).toBe(45);
    expect((await admin.get('/api/admin/ai-calls?cursor=junk')).status).toBe(400);
  });

  it('works for the owner and the admin and is 403 for a trainer and a member', async () => {
    await insertCall();
    expect((await owner.get('/api/admin/ai-calls')).status).toBe(200);
    expect((await admin.get('/api/admin/ai-calls')).status).toBe(200);
    for (const agent of [trainer, member]) {
      for (const path of [
        '/api/admin/ai-calls',
        '/api/admin/ai-calls/status',
        '/api/admin/ai-calls/settings',
        `/api/admin/ai-calls/${new Types.ObjectId()}/transcript`,
      ]) {
        expect((await agent.get(path)).status, path).toBe(403);
      }
      expect(
        (await send(agent, 'patch', '/api/admin/ai-calls/settings', { enabled: true })).status,
      ).toBe(403);
    }
  });

  it('needs a session', async () => {
    const anon = (await import('supertest')).default(app);
    expect((await anon.get('/api/admin/ai-calls')).status).toBe(401);
  });
});

describe('RB-67: transcripts', () => {
  it('returns the lines to the owner and the admin, 404 once purged or when none was kept', async () => {
    const call = await insertCall({ hasTranscript: true });
    await CallTranscript.create({
      callLogId: call._id,
      lines: [
        { from: 'assistant', text: 'Hello' },
        { from: 'caller', text: 'Hi, pilates timings?' },
      ],
      createdAt: NOW,
    });
    for (const agent of [owner, admin]) {
      const res = await agent.get(`/api/admin/ai-calls/${call._id}/transcript`);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(callTranscriptSchema.parse(res.body).lines).toHaveLength(2);
    }
    await CallTranscript.deleteMany({}); // what the 30-day TTL does
    const gone = await admin.get(`/api/admin/ai-calls/${call._id}/transcript`);
    expect(gone.status).toBe(404);
    expect(gone.body.error.code).toBe('transcript_not_found');
    expect((await admin.get('/api/admin/ai-calls/not-an-id/transcript')).status).toBe(404);
    expect((await admin.get(`/api/admin/ai-calls/${new Types.ObjectId()}/transcript`)).status).toBe(
      404,
    );
  });
});

describe('RB-67: status and settings', () => {
  it('status reports the provider, whether it is configured and the owner switch', async () => {
    const off = await admin.get('/api/admin/ai-calls/status');
    expect(callStatusSchema.parse(off.body)).toEqual({
      provider: 'generic',
      configured: true,
      enabled: false,
      live: false,
    });
    await CallSettingsModel.create({ key: 'default', enabled: true });
    expect(callStatusSchema.parse((await admin.get('/api/admin/ai-calls/status')).body).live).toBe(
      true,
    );
    const ownerOff = await loginAs(appOff, 'owner');
    expect(callStatusSchema.parse((await ownerOff.get('/api/admin/ai-calls/status')).body)).toEqual(
      { provider: null, configured: false, enabled: true, live: false },
    );
  });

  it('settings start as the defaults, off', async () => {
    const res = await admin.get('/api/admin/ai-calls/settings');
    expect(callSettingsSchema.parse(res.body)).toEqual(CALL_SETTINGS_DEFAULT);
    expect(res.body.enabled).toBe(false);
  });

  it('the owner can change settings; an admin cannot', async () => {
    const denied = await send(admin, 'patch', '/api/admin/ai-calls/settings', { enabled: true });
    expect(denied.status).toBe(403);
    const ok = await send(owner, 'patch', '/api/admin/ai-calls/settings', {
      enabled: true,
      hoursFrom: '08:00',
      languages: ['en'],
    });
    expect(ok.status).toBe(200);
    expect(callSettingsSchema.parse(ok.body)).toMatchObject({
      enabled: true,
      hoursFrom: '08:00',
      hoursTo: '22:00',
      languages: ['en'],
    });
    expect(
      callSettingsSchema.parse((await admin.get('/api/admin/ai-calls/settings')).body).enabled,
    ).toBe(true);
  });

  it.each([
    ['an empty body', {}],
    ['an unknown key', { handoffNumber: '1' }],
    ['closing before opening', { hoursFrom: '10:00', hoursTo: '09:00' }],
    ['no language', { languages: [] }],
    ['a 301-character greeting', { greeting: 'x'.repeat(301) }],
  ])('400 for %s', async (_n, body) => {
    expect((await send(owner, 'patch', '/api/admin/ai-calls/settings', body)).status).toBe(400);
  });

  it('checks the new hours against the saved one when only one is sent', async () => {
    const bad = await send(owner, 'patch', '/api/admin/ai-calls/settings', { hoursTo: '05:00' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('invalid_hours');
  });

  it.each([
    'Call us on 9000771031',
    'Call +91 90007 71031',
    'Write to front@boss.example',
    'See https://boss.example',
    'Save 9000 771 031 now',
  ])('refuses a greeting with contact details: %s', async (greeting) => {
    const res = await send(owner, 'patch', '/api/admin/ai-calls/settings', { greeting });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('greeting_contact_info');
    expect(await CallSettingsModel.countDocuments()).toBe(0);
  });
});

describe('RB-69: the settings audit holds key names only', () => {
  it('records which keys changed, never the greeting, and nothing for a no-op', async () => {
    const greeting = 'Welcome to BOSS. This is an AI assistant and the call is recorded.';
    await send(owner, 'patch', '/api/admin/ai-calls/settings', { greeting, enabled: true });
    const rows = await AuditLog.find({ action: 'call_settings.update' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toEqual({ changed: ['enabled', 'greeting'] });
    expect(rows[0]!.before).toBeUndefined();
    expect(JSON.stringify(rows)).not.toContain('Welcome');
    await send(owner, 'patch', '/api/admin/ai-calls/settings', { greeting, enabled: true });
    expect(await AuditLog.countDocuments({ action: 'call_settings.update' })).toBe(1);
  });
});

describe('no phone number or personal field in any GET', () => {
  it('scans the list, status, settings and transcript', async () => {
    const call = await insertCall({
      outcome: 'lead',
      leadStatus: 'created',
      lead: { name: 'Ananya Rao', goal: null, preferredTime: null },
      hasTranscript: true,
    });
    await CallTranscript.create({
      callLogId: call._id,
      lines: [{ from: 'caller', text: 'Hello' }],
      createdAt: NOW,
    });
    await insertCall({ outcome: 'existing_member', memberId: kabirId });
    for (const path of [
      '/api/admin/ai-calls',
      '/api/admin/ai-calls/status',
      '/api/admin/ai-calls/settings',
      `/api/admin/ai-calls/${call._id}/transcript`,
    ]) {
      const res = await owner.get(path);
      expect(res.status, path).toBe(200);
      assertNoPhone(res.body);
      assertNoPersonalData(res.body);
      expect(JSON.stringify(res.body)).not.toContain('9000771099');
    }
  });
});
