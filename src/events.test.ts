import { randomUUID } from 'node:crypto';
import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { istInstant } from './domain/attendance';
import { GymEventModel } from './models/event';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { createMember, memberAgent } from './test/buddy-helpers';
import { syncCheckInIndexes } from './test/checkin-helpers';
import { feedApp, makeJpeg, uploadImage } from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
let now = istInstant('2026-12-14', '10:00');
let ctx: Awaited<ReturnType<typeof feedApp>>;
let admin: Agent;
let member: Agent;

const create = (title: string, extra: Record<string, unknown> = {}) =>
  send(admin, 'post', '/api/admin/events', {
    clientId: randomUUID(),
    title,
    date: '2026-12-15',
    startTime: '06:00',
    endTime: '07:00',
    location: 'Boss Gandhipark',
    ...extra,
  });

beforeAll(async () => {
  await connectTestDb();
  await syncCheckInIndexes();
  ctx = await feedApp({ clock: () => now });
  await createUser('admin');
  await createUser('trainer');
  // No date of birth: Community is closed to him, events are not.
  await createMember('Ishaan', { dob: null });
  admin = await loginAs(ctx.app, 'admin');
  member = await memberAgent(ctx.app, 'Ishaan');
});
afterAll(async () => {
  await ctx.cleanup();
  await closeTestDb();
});
beforeEach(async () => {
  now = istInstant('2026-12-14', '10:00');
  await GymEventModel.deleteMany({});
});

describe('GET /api/events (E-05)', () => {
  it('lists upcoming and cancelled-but-not-started events by start time, members only', async () => {
    const mediaId = (
      await uploadImage(admin, await makeJpeg(), 'event', { url: '/api/admin/media/upload' })
    ).body.media.id;
    await create('Later', { date: '2026-12-20' });
    await create('HYROX Bootcamp', { mediaId });
    const off = (await create('Yoga', { date: '2026-12-16' })).body.event.id;
    await send(admin, 'post', `/api/admin/events/${off}/cancel`, {});
    const res = await member.get('/api/events');
    expect(res.status).toBe(200);
    expect(
      res.body.events.map((e: { title: string; status: string }) => [e.title, e.status]),
    ).toEqual([
      ['HYROX Bootcamp', 'scheduled'],
      ['Yoga', 'cancelled'],
      ['Later', 'scheduled'],
    ]);
    expect(res.body.events[0]).not.toHaveProperty('createdBy');
    expect(res.body.events[0].photo.variants.thumb.url).toMatch(/^\/media\/u\//);
    assertNoPersonalData(res.body);
    expect((await (await loginAs(ctx.app, 'trainer')).get('/api/events')).status).toBe(403);
    expect((await admin.get('/api/events')).status).toBe(403);
  });

  it('drops events once they end, but the detail still opens', async () => {
    const id = (await create('HYROX Bootcamp')).body.event.id;
    now = istInstant('2026-12-15', '06:30');
    expect((await member.get('/api/events')).body.events).toHaveLength(1); // happening now
    now = istInstant('2026-12-15', '07:00');
    expect((await member.get('/api/events')).body.events).toHaveLength(0);
    const detail = await member.get(`/api/events/${id}`);
    expect([detail.status, detail.body.event.title]).toEqual([200, 'HYROX Bootcamp']);
    const missing = await member.get('/api/events/64b000000000000000000000');
    expect([missing.status, missing.body.error.code]).toEqual([404, 'event_not_found']);
  });
});
