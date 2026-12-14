import { randomUUID } from 'node:crypto';
import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { istInstant } from './domain/attendance';
import { AuditLog } from './models/audit-log';
import { GymEventModel } from './models/event';
import { Media } from './models/media';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { syncCheckInIndexes } from './test/checkin-helpers';
import { feedApp, makeJpeg, uploadImage } from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
let now = istInstant('2026-12-14', '10:00');
let ctx: Awaited<ReturnType<typeof feedApp>>;
let owner: Agent;
let admin: Agent;

const EVENT = {
  title: 'HYROX Bootcamp',
  description: 'Bring water',
  date: '2026-12-15',
  startTime: '06:00',
  endTime: '07:00',
  location: 'Boss Gandhipark',
};
const photo = async (agent: Agent) =>
  (await uploadImage(agent, await makeJpeg(), 'event', { url: '/api/admin/media/upload' })).body
    .media.id as string;
const create = (agent: Agent, extra: Record<string, unknown> = {}) =>
  send(agent, 'post', '/api/admin/events', { clientId: randomUUID(), ...EVENT, ...extra });

beforeAll(async () => {
  await connectTestDb();
  await syncCheckInIndexes();
  await Media.syncIndexes();
  ctx = await feedApp({ clock: () => now });
  await createUser('owner');
  await createUser('admin');
  await createUser('trainer');
  owner = await loginAs(ctx.app, 'owner');
  admin = await loginAs(ctx.app, 'admin');
});
afterAll(async () => {
  await ctx.cleanup();
  await closeTestDb();
});
beforeEach(async () => {
  now = istInstant('2026-12-14', '10:00');
  await GymEventModel.deleteMany({});
  await AuditLog.deleteMany({});
});

describe('POST /api/admin/events (E-01)', () => {
  it('creates an event with a photo once per clientId, audited, with public fields only', async () => {
    const clientId = randomUUID();
    const mediaId = await photo(admin);
    const res = await create(admin, { clientId, mediaId });
    expect(res.status).toBe(201);
    expect(res.body.event).toMatchObject({
      ...EVENT,
      startsAt: '2026-12-15T00:30:00.000Z',
      endsAt: '2026-12-15T01:30:00.000Z',
      status: 'scheduled',
      createdBy: { firstName: 'admin', role: 'admin' },
      cancelledAt: null,
    });
    expect(res.body.event.photo.variants.medium.url).toMatch(/^\/media\/u\/event\//);
    assertNoPersonalData(res.body);
    expect(await Media.findById(mediaId).lean()).toMatchObject({
      status: 'attached',
      attachedTo: { type: 'event' },
    });
    const replay = await create(admin, { clientId, mediaId });
    expect([replay.status, replay.body.event.id]).toEqual([200, res.body.event.id]);
    expect(await AuditLog.countDocuments({ action: 'event.create' })).toBe(1);
    const reused = await create(admin, { mediaId });
    expect([reused.status, reused.body.error.code]).toEqual([409, 'media_already_used']);
  });

  it('rejects past, overnight and contact-detail events and member media', async () => {
    const code = async (extra: Record<string, unknown>) =>
      (await create(owner, extra)).body.error.code;
    expect(await code({ date: '2026-12-14', startTime: '09:00', endTime: '11:00' })).toBe(
      'event_in_past',
    );
    expect(await code({ startTime: '22:00', endTime: '01:00' })).toBe('event_time_invalid');
    expect(await code({ description: 'WhatsApp 98765 43210' })).toBe('event_contact_info');
    expect(await code({ startTime: '06:15' })).toBe('validation_error');
    expect(await code({ mediaId: '64b000000000000000000000' })).toBe('media_not_found');
    expect(await GymEventModel.countDocuments()).toBe(0);
  });

  it('is owner and admin only', async () => {
    const trainer = await loginAs(ctx.app, 'trainer');
    expect((await create(trainer)).status).toBe(403);
    expect((await trainer.get('/api/admin/events')).status).toBe(403);
  });
});

describe('PATCH /api/admin/events/:id', () => {
  it('edits fields, swaps and removes the photo (old one marked deleted), audits field names', async () => {
    const first = await photo(owner);
    const id = (await create(owner, { mediaId: first })).body.event.id;
    const second = await photo(owner);
    const res = await send(owner, 'patch', `/api/admin/events/${id}`, {
      title: 'HYROX Bootcamp II',
      startTime: '06:30',
      endTime: '07:30',
      mediaId: second,
    });
    expect(res.status).toBe(200);
    expect(res.body.event).toMatchObject({
      title: 'HYROX Bootcamp II',
      description: 'Bring water',
      startsAt: '2026-12-15T01:00:00.000Z',
      photo: { id: second },
    });
    expect((await Media.findById(first).lean())!.status).toBe('deleted');
    const audit = await AuditLog.findOne({ action: 'event.update' }).lean();
    expect((audit!.after as { changed: string[] }).changed.sort()).toEqual(
      ['endTime', 'mediaId', 'startTime', 'title'].sort(),
    );
    const removed = await send(owner, 'patch', `/api/admin/events/${id}`, { mediaId: null });
    expect(removed.body.event.photo).toBeNull();
    expect((await Media.findById(second).lean())!.status).toBe('deleted');
    const bad = await send(owner, 'patch', `/api/admin/events/${id}`, { endTime: '05:00' });
    expect(bad.body.error.code).toBe('event_time_invalid');
  });

  it('cancelled and ended events are read-only', async () => {
    const id = (await create(owner)).body.event.id;
    now = istInstant('2026-12-15', '07:00');
    const ended = await send(owner, 'patch', `/api/admin/events/${id}`, { title: 'Later' });
    expect([ended.status, ended.body.error.code]).toEqual([409, 'event_ended']);
    expect((await send(owner, 'post', `/api/admin/events/${id}/cancel`, {})).body.error.code).toBe(
      'event_ended',
    );
  });
});

describe('cancel and lists (E-05)', () => {
  it('cancels once with a reason; scopes list upcoming, past and cancelled', async () => {
    const a = (await create(owner, { title: 'Morning run' })).body.event.id;
    const b = (await create(owner, { title: 'Yoga', date: '2026-12-16' })).body.event.id;
    await GymEventModel.create({
      ...EVENT,
      title: 'Old event',
      date: '2026-12-01',
      startsAt: istInstant('2026-12-01', '06:00'),
      endsAt: istInstant('2026-12-01', '07:00'),
      createdBy: (await GymEventModel.findById(a))!.createdBy,
      updatedBy: (await GymEventModel.findById(a))!.createdBy,
      clientId: randomUUID(),
    });
    const res = await send(owner, 'post', `/api/admin/events/${b}/cancel`, { reason: 'Coach ill' });
    expect(res.body.event).toMatchObject({ status: 'cancelled', cancelReason: 'Coach ill' });
    expect(await AuditLog.countDocuments({ action: 'event.cancel' })).toBe(1);
    const again = await send(owner, 'post', `/api/admin/events/${b}/cancel`, {});
    expect([again.status, again.body.error.code]).toEqual([409, 'event_cancelled']);
    const titles = async (scope: string) =>
      (await owner.get(`/api/admin/events?scope=${scope}`)).body.events.map(
        (e: { title: string }) => e.title,
      );
    expect(await titles('upcoming')).toEqual(['Morning run']);
    expect(await titles('past')).toEqual(['Old event']);
    expect(await titles('cancelled')).toEqual(['Yoga']);
    expect((await owner.get('/api/admin/events?cursor=zzz')).body.error.code).toBe(
      'invalid_cursor',
    );
    expect((await owner.get('/api/admin/events/64b000000000000000000000')).status).toBe(404);
  });

  it('pages 20 at a time in start order', async () => {
    for (let i = 0; i < 22; i++) {
      await create(admin, {
        title: `Event ${String(i).padStart(2, '0')}`,
        date: '2026-12-20',
        startTime: '06:00',
      });
    }
    const p1 = await admin.get('/api/admin/events');
    expect(p1.body.events).toHaveLength(20);
    const p2 = await admin.get(`/api/admin/events?cursor=${p1.body.nextCursor}`);
    expect(p2.body.events).toHaveLength(2);
    expect(p2.body.nextCursor).toBeNull();
    const ids = new Set([...p1.body.events, ...p2.body.events].map((e: { id: string }) => e.id));
    expect(ids.size).toBe(22);
  });
});
