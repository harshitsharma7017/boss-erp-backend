import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { addDays } from './domain/roster-rules';
import { AuditLog } from './models/audit-log';
import { Inquiry } from './models/inquiry';
import { User } from './models/user';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import {
  INQUIRY_NOW,
  INQUIRY_TODAY,
  followUpDate,
  nextPhone,
  postInquiry,
  seedInquiry,
  syncInquiryIndexes,
} from './test/inquiry-helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
let now = INQUIRY_NOW;
const app = createApp({ env: testEnv(), clock: () => now });
let owner: Agent;
let admin: Agent;

const base = '/api/admin/inquiries';
const get = (agent: Agent, url: string) => agent.get(url);
const view = async (v: string, q = '') =>
  (await get(admin, `${base}?view=${v}${q ? `&q=${encodeURIComponent(q)}` : ''}`)).body;

beforeAll(async () => {
  await connectTestDb();
  await syncInquiryIndexes();
  await User.syncIndexes();
  await createUser('owner');
  await createUser('admin');
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
});
afterAll(closeTestDb);
beforeEach(async () => {
  now = INQUIRY_NOW;
  await Inquiry.deleteMany({});
  await AuditLog.deleteMany({});
});

describe('POST /admin/inquiries (INQ-01)', () => {
  it('creates a new open inquiry with the required fields only', async () => {
    const phone = nextPhone();
    const res = await postInquiry(admin, { phone, name: 'Ananya Rao' });
    expect(res.status).toBe(201);
    expect(res.body.inquiry).toMatchObject({
      name: 'Ananya Rao',
      phone,
      email: null,
      status: 'new',
      followUpOn: '2026-12-17',
      due: null,
      goal: null,
      gender: null,
      notes: '',
      followUps: [],
      member: null,
      match: null,
      createdBy: { firstName: 'admin', role: 'admin' },
    });
    expect(await Inquiry.countDocuments({})).toBe(1);
  });

  it('stores the optional fields and the audit row has only the source', async () => {
    const res = await postInquiry(owner, {
      name: 'Karan Mehta',
      email: 'Karan@Example.com',
      gender: 'male',
      dateOfBirth: '1999-05-04',
      goal: 'muscle_gain',
      preferredTime: 'morning',
      notes: 'Knee niggle',
      source: 'referral',
    });
    expect(res.status).toBe(201);
    expect(res.body.inquiry).toMatchObject({
      email: 'karan@example.com',
      gender: 'male',
      dateOfBirth: '1999-05-04',
      goal: 'muscle_gain',
      preferredTime: 'morning',
      notes: 'Knee niggle',
      source: 'referral',
    });
    const rows = await AuditLog.find({ action: 'inquiry.create' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toEqual({ source: 'referral' });
    expect(JSON.stringify(rows)).not.toMatch(/Karan|Knee|example\.com|\+91\d{10}/);
  });

  it('replays the same clientId as 200 with one row', async () => {
    const clientId = randomUUID();
    const body = { clientId, phone: nextPhone() };
    expect((await postInquiry(admin, body)).status).toBe(201);
    const again = await postInquiry(admin, body);
    expect(again.status).toBe(200);
    expect(await Inquiry.countDocuments({})).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'inquiry.create' })).toBe(1);
  });

  it('rejects a bad phone, a past date, a date over 365 days and missing fields', async () => {
    for (const body of [
      { phone: '+14155550100' },
      { phone: '9000300001' },
      { followUpOn: '2026-12-15' },
      { followUpOn: '2027-12-17' },
      { name: '' },
      { source: 'tv' },
      { followUpOn: undefined },
    ]) {
      const res = await postInquiry(admin, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect((await postInquiry(admin, { followUpOn: '2026-12-15' })).body.error.code).toBe(
      'follow_up_date_invalid',
    );
    expect((await postInquiry(admin, { followUpOn: '2027-12-16' })).status).toBe(201);
    expect(await Inquiry.countDocuments({})).toBe(1);
  });

  it('uses the IST day: 18:29Z accepts the same day, 18:31Z does not', async () => {
    now = new Date('2026-12-16T18:29:00Z');
    expect((await postInquiry(admin, { followUpOn: '2026-12-16' })).status).toBe(201);
    now = new Date('2026-12-16T18:31:00Z');
    const res = await postInquiry(admin, { followUpOn: '2026-12-16' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('follow_up_date_invalid');
  });
});

describe('one open inquiry per mobile (INQ-02)', () => {
  it('answers 409 inquiry_exists with the existing id', async () => {
    const phone = nextPhone();
    const first = await postInquiry(admin, { phone });
    const second = await postInquiry(owner, { phone });
    expect(second.status).toBe(409);
    expect(second.body.error).toMatchObject({
      code: 'inquiry_exists',
      inquiryId: first.body.inquiry.id,
    });
    expect(await Inquiry.countDocuments({})).toBe(1);
  });

  it('allows a new inquiry once the old one is lost', async () => {
    const phone = nextPhone();
    const first = await postInquiry(admin, { phone });
    await send(admin, 'post', `${base}/${first.body.inquiry.id}/lose`, { reason: 'price' });
    expect((await postInquiry(admin, { phone })).status).toBe(201);
    expect(await Inquiry.countDocuments({ phone })).toBe(2);
  });

  it('answers 409 when a PATCH moves to another open inquiry mobile', async () => {
    const a = await postInquiry(admin, { phone: nextPhone() });
    const b = await postInquiry(admin, { phone: nextPhone() });
    const res = await send(admin, 'patch', `${base}/${b.body.inquiry.id}`, {
      phone: a.body.inquiry.phone,
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'inquiry_exists', inquiryId: a.body.inquiry.id });
  });
});

describe('GET /admin/inquiries views (INQ-03)', () => {
  it('Due lists today and overdue, oldest follow-up first, with the due state', async () => {
    const today = await seedInquiry({ name: 'Today', followUpOn: followUpDate(0) });
    const late = await seedInquiry({ name: 'Late', followUpOn: followUpDate(-2) });
    await seedInquiry({ name: 'Later', followUpOn: followUpDate(1) });
    await seedInquiry({ name: 'Gone', status: 'lost', closedAt: INQUIRY_NOW });
    const body = await view('due');
    expect(body.inquiries.map((i: { name: string }) => i.name)).toEqual(['Late', 'Today']);
    expect(body.inquiries.map((i: { due: string }) => i.due)).toEqual(['overdue', 'today']);
    expect(body.inquiries[0].id).toBe(String(late._id));
    expect(body.inquiries[1].id).toBe(String(today._id));
    expect(body.nextCursor).toBeNull();
  });

  it('the default view is Due', async () => {
    await seedInquiry({ name: 'Today' });
    await seedInquiry({ name: 'Later', followUpOn: followUpDate(3) });
    const res = await get(admin, base);
    expect(res.body.inquiries.map((i: { name: string }) => i.name)).toEqual(['Today']);
  });

  it('seeds on the test clock whatever the real date is', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-06-15T06:00:00Z') });
    try {
      await seedInquiry({ name: 'Today' });
      await seedInquiry({ name: 'Late', followUpOn: followUpDate(-1) });
    } finally {
      vi.useRealTimers();
    }
    const body = await view('due');
    expect(body.inquiries.map((i: { due: string }) => i.due)).toEqual(['overdue', 'today']);
    expect(body.inquiries[1].followUpOn).toBe(INQUIRY_TODAY);
  });

  it('flips from today to overdue at 18:30Z', async () => {
    await seedInquiry({ name: 'Edge', followUpOn: followUpDate(0) });
    now = new Date('2026-12-16T18:29:00Z');
    expect((await view('due')).inquiries[0].due).toBe('today');
    now = new Date('2026-12-16T18:31:00Z');
    expect((await view('due')).inquiries[0].due).toBe('overdue');
  });

  it('Open lists every open inquiry newest first; Enrolled and Lost by close date', async () => {
    await seedInquiry({ name: 'Old', followUpOn: followUpDate(5) });
    await seedInquiry({ name: 'New', status: 'follow_up', followUpOn: followUpDate(1) });
    await seedInquiry({ name: 'L1', status: 'lost', closedAt: new Date('2026-12-01T00:00:00Z') });
    await seedInquiry({ name: 'L2', status: 'lost', closedAt: new Date('2026-12-10T00:00:00Z') });
    await seedInquiry({
      name: 'E1',
      status: 'enrolled',
      closedAt: new Date('2026-12-05T00:00:00Z'),
    });
    const names = (b: { inquiries: { name: string }[] }) => b.inquiries.map((i) => i.name);
    expect(names(await view('open'))).toEqual(['New', 'Old']);
    expect(names(await view('lost'))).toEqual(['L2', 'L1']);
    expect(names(await view('enrolled'))).toEqual(['E1']);
    const lost = (await view('lost')).inquiries[0];
    expect(lost).toMatchObject({ status: 'lost', followUpOn: null, due: null });
    expect(lost.closedAt).toBe('2026-12-10T00:00:00.000Z');
  });

  it('pages 20 at a time with a cursor, with no gaps or repeats', async () => {
    for (let i = 0; i < 25; i++) await seedInquiry({ name: `P${i}` });
    for (const v of ['due', 'open']) {
      const first = await view(v);
      expect(first.inquiries).toHaveLength(20);
      expect(first.nextCursor).toEqual(expect.any(String));
      const second = (await get(admin, `${base}?view=${v}&cursor=${first.nextCursor}`)).body;
      expect(second.inquiries).toHaveLength(5);
      expect(second.nextCursor).toBeNull();
      const ids = [...first.inquiries, ...second.inquiries].map((i: { id: string }) => i.id);
      expect(new Set(ids).size).toBe(25);
    }
    const bad = await get(admin, `${base}?view=due&cursor=nonsense`);
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('invalid_cursor');
  });

  it('rejects an unknown view', async () => {
    const res = await get(admin, `${base}?view=all`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
  });
});

describe('search (INQ-04)', () => {
  beforeEach(async () => {
    await seedInquiry({ name: 'Karan Mehta', phone: '+919000100002' });
    await seedInquiry({ name: 'Ananya', phone: '+919000100001' });
    await seedInquiry({ name: 'Sneha (R)', phone: '+919000100003' });
  });
  const names = async (q: string) =>
    (await view('open', q)).inquiries.map((i: { name: string }) => i.name);

  it('finds a name, contains and case-insensitive', async () => {
    expect(await names('kar')).toEqual(['Karan Mehta']);
    expect(await names('MEHTA')).toEqual(['Karan Mehta']);
  });
  it('finds mobile digits', async () => {
    expect(await names('100001')).toEqual(['Ananya']);
    expect(await names('+91 90001 00002')).toEqual(['Karan Mehta']);
  });
  it('treats regex characters literally', async () => {
    expect(await names('.*')).toEqual([]);
    expect(await names('(R)')).toEqual(['Sneha (R)']);
  });
  it('searches within the view only', async () => {
    await seedInquiry({ name: 'Karan Lost', status: 'lost', closedAt: INQUIRY_NOW });
    expect(await names('karan')).toEqual(['Karan Mehta']);
  });
  it('rejects a one-character query', async () => {
    const res = await get(admin, `${base}?view=open&q=a`);
    expect(res.status).toBe(400);
  });
});

describe('GET /admin/inquiries/:id (INQ-05)', () => {
  it('returns every field with the log newest first and first names only', async () => {
    const created = await postInquiry(admin, {
      name: 'Karan Mehta',
      email: 'k@example.com',
      gender: 'male',
      dateOfBirth: '1999-05-04',
      goal: 'strength',
      preferredTime: 'evening',
      notes: 'n',
    });
    const id = created.body.inquiry.id;
    await send(owner, 'post', `${base}/${id}/follow-ups`, {
      note: 'first call',
      nextFollowUpOn: '2026-12-18',
    });
    now = new Date(INQUIRY_NOW.getTime() + 3_600_000);
    await send(admin, 'post', `${base}/${id}/follow-ups`, {
      note: 'second call',
      nextFollowUpOn: '2026-12-20',
    });
    const { inquiry } = (await get(admin, `${base}/${id}`)).body;
    expect(inquiry).toMatchObject({
      id,
      name: 'Karan Mehta',
      email: 'k@example.com',
      gender: 'male',
      dateOfBirth: '1999-05-04',
      goal: 'strength',
      preferredTime: 'evening',
      notes: 'n',
      status: 'follow_up',
      followUpOn: '2026-12-20',
      createdBy: { firstName: 'admin', role: 'admin' },
    });
    expect(inquiry.followUps.map((f: { note: string }) => f.note)).toEqual([
      'second call',
      'first call',
    ]);
    expect(inquiry.followUps[0]).toMatchObject({
      by: { firstName: 'admin', role: 'admin' },
      nextFollowUpOn: '2026-12-20',
    });
    for (const f of inquiry.followUps) {
      expect(Object.keys(f.by).sort()).toEqual(['firstName', 'id', 'role']);
    }
    expect(Object.keys(inquiry.createdBy).sort()).toEqual(['firstName', 'id', 'role']);
  });

  it('answers 404 inquiry_not_found for an unknown or malformed id', async () => {
    for (const id of [String(new Types.ObjectId()), 'nope']) {
      const res = await get(admin, `${base}/${id}`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('inquiry_not_found');
    }
  });
});

describe('POST /admin/inquiries/:id/follow-ups (INQ-06)', () => {
  const make = async () => (await postInquiry(admin)).body.inquiry.id as string;
  const follow = (id: string, body: object) =>
    send(admin, 'post', `${base}/${id}/follow-ups`, body);

  it('moves new to follow_up and the due date to the new date', async () => {
    const id = await make();
    const res = await follow(id, { note: 'Called, will visit', nextFollowUpOn: '2026-12-19' });
    expect(res.status).toBe(201);
    expect(res.body.inquiry).toMatchObject({
      status: 'follow_up',
      followUpOn: '2026-12-19',
      due: null,
    });
    expect(res.body.inquiry.followUps).toHaveLength(1);
    const again = await follow(id, { note: 'again', nextFollowUpOn: '2026-12-16' });
    expect(again.body.inquiry).toMatchObject({
      status: 'follow_up',
      followUpOn: '2026-12-16',
      due: 'today',
    });
    expect(again.body.inquiry.followUps).toHaveLength(2);
    expect(await AuditLog.countDocuments({ entity: 'inquiry', action: /follow/ })).toBe(0);
  });

  it('needs a note and a date inside the window', async () => {
    const id = await make();
    expect((await follow(id, { note: ' ', nextFollowUpOn: '2026-12-19' })).status).toBe(400);
    expect((await follow(id, { note: 'x'.repeat(501), nextFollowUpOn: '2026-12-19' })).status).toBe(
      400,
    );
    const past = await follow(id, { note: 'x', nextFollowUpOn: '2026-12-15' });
    expect(past.status).toBe(400);
    expect(past.body.error.code).toBe('follow_up_date_invalid');
    expect((await follow(id, { note: 'x', nextFollowUpOn: '2027-12-17' })).status).toBe(400);
    expect((await Inquiry.findById(id))!.followUps).toHaveLength(0);
  });

  it('holds at most 100 entries', async () => {
    const id = await make();
    const entry = () => ({
      at: INQUIRY_NOW,
      by: new Types.ObjectId(),
      note: 'n',
      nextFollowUpOn: followUpDate(1),
    });
    await Inquiry.updateOne(
      { _id: id },
      { $set: { followUps: Array.from({ length: 99 }, entry) } },
    );
    expect((await follow(id, { note: 'last', nextFollowUpOn: '2026-12-19' })).status).toBe(201);
    const res = await follow(id, { note: 'one too many', nextFollowUpOn: '2026-12-19' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('follow_up_limit');
    expect((await Inquiry.findById(id))!.followUps).toHaveLength(100);
  });

  it('answers 409 on a closed inquiry and 404 on an unknown one', async () => {
    const id = await make();
    await send(admin, 'post', `${base}/${id}/lose`, { reason: 'price' });
    const res = await follow(id, { note: 'x', nextFollowUpOn: '2026-12-19' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('inquiry_closed');
    expect(
      (await follow(String(new Types.ObjectId()), { note: 'x', nextFollowUpOn: '2026-12-19' }))
        .status,
    ).toBe(404);
  });
});

describe('PATCH /admin/inquiries/:id (INQ-07)', () => {
  const make = async () =>
    (await postInquiry(admin, { email: 'a@example.com', goal: 'strength' })).body.inquiry
      .id as string;
  const patch = (id: string, body: object) => send(admin, 'patch', `${base}/${id}`, body);

  it('edits fields and can clear the optional ones', async () => {
    const id = await make();
    const res = await patch(id, {
      name: 'Ananya R',
      email: null,
      goal: null,
      preferredTime: 'flexible',
      followUpOn: '2026-12-25',
    });
    expect(res.status).toBe(200);
    expect(res.body.inquiry).toMatchObject({
      name: 'Ananya R',
      email: null,
      goal: null,
      preferredTime: 'flexible',
      followUpOn: '2026-12-25',
    });
  });

  it('audits the field names only, never the values', async () => {
    const id = await make();
    await patch(id, {
      name: 'Secret Name',
      notes: 'secret note',
      phone: '+919000399999',
      email: null,
    });
    const rows = await AuditLog.find({ action: 'inquiry.update' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toEqual({ changed: ['name', 'phone', 'email', 'notes'] });
    expect(JSON.stringify(rows)).not.toMatch(/Secret|9000399999|example/);
  });

  it('ignores unchanged values without an audit row', async () => {
    const id = await make();
    expect((await patch(id, { goal: 'strength' })).status).toBe(200);
    expect(await AuditLog.countDocuments({ action: 'inquiry.update' })).toBe(0);
  });

  it('rejects an empty body, a bad date and a closed inquiry', async () => {
    const id = await make();
    expect((await patch(id, {})).status).toBe(400);
    const bad = await patch(id, { followUpOn: '2026-12-01' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('follow_up_date_invalid');
    await send(admin, 'post', `${base}/${id}/lose`, { reason: 'timing' });
    const closed = await patch(id, { name: 'Late' });
    expect(closed.status).toBe(409);
    expect(closed.body.error.code).toBe('inquiry_closed');
    expect((await patch(String(new Types.ObjectId()), { name: 'x' })).status).toBe(404);
  });
});

describe('POST /admin/inquiries/:id/lose (INQ-08, INQ-14)', () => {
  it('closes with a reason, leaves Due and Open, and sets the purge date', async () => {
    const created = await postInquiry(admin, { followUpOn: '2026-12-16' });
    const id = created.body.inquiry.id;
    expect((await view('due')).inquiries).toHaveLength(1);
    const res = await send(admin, 'post', `${base}/${id}/lose`, {
      reason: 'price',
      note: ' too dear ',
    });
    expect(res.status).toBe(200);
    expect(res.body.inquiry).toMatchObject({
      status: 'lost',
      followUpOn: null,
      due: null,
      lostReason: 'price',
      lostNote: 'too dear',
    });
    expect(res.body.inquiry.closedAt).toBe(INQUIRY_NOW.toISOString());
    const row = (await Inquiry.findById(id))!;
    expect(row.open).toBe(false);
    expect(row.purgeAt!.getTime()).toBe(INQUIRY_NOW.getTime() + 180 * 86_400_000);
    expect((await view('due')).inquiries).toHaveLength(0);
    expect((await view('open')).inquiries).toHaveLength(0);
    expect((await view('lost')).inquiries).toHaveLength(1);
    const audit = await AuditLog.find({ action: 'inquiry.lose' }).lean();
    expect(audit.map((a) => a.after)).toEqual([{ reason: 'price' }]);
  });

  it('needs a known reason and an open inquiry', async () => {
    const id = (await postInquiry(admin)).body.inquiry.id;
    expect((await send(admin, 'post', `${base}/${id}/lose`, {})).status).toBe(400);
    expect((await send(admin, 'post', `${base}/${id}/lose`, { reason: 'mood' })).status).toBe(400);
    await send(admin, 'post', `${base}/${id}/lose`, { reason: 'other' });
    const again = await send(admin, 'post', `${base}/${id}/lose`, { reason: 'other' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('inquiry_closed');
  });
});

describe('DELETE /admin/inquiries/:id (INQ-13)', () => {
  it('lets the owner delete any inquiry at once and audits the status', async () => {
    const open = (await postInquiry(admin)).body.inquiry.id;
    const lost = await seedInquiry({ status: 'lost', closedAt: INQUIRY_NOW });
    for (const id of [open, String(lost._id)]) {
      const res = await send(owner, 'delete', `${base}/${id}`);
      expect(res.status).toBe(204);
      expect(await Inquiry.findById(id)).toBeNull();
    }
    const rows = await AuditLog.find({ action: 'inquiry.delete' }).sort({ createdAt: 1 }).lean();
    expect(rows.map((r) => r.after)).toEqual([{ status: 'new' }, { status: 'lost' }]);
    expect((await send(owner, 'delete', `${base}/${open}`)).status).toBe(404);
  });

  it('refuses an admin', async () => {
    const id = (await postInquiry(admin)).body.inquiry.id;
    expect((await send(admin, 'delete', `${base}/${id}`)).status).toBe(403);
    expect(await Inquiry.countDocuments({})).toBe(1);
  });
});

describe('retention fields (INQ-14)', () => {
  it('only lost inquiries carry a purge date', async () => {
    const id = (await postInquiry(admin)).body.inquiry.id;
    expect((await Inquiry.findById(id))!.purgeAt).toBeNull();
    await send(admin, 'post', `${base}/${id}/lose`, { reason: 'price' });
    expect((await Inquiry.findById(id))!.purgeAt).toBeInstanceOf(Date);
  });
});

describe('GET /admin/inquiries/due-count (INQ-17)', () => {
  it('equals the Due list length', async () => {
    await seedInquiry({ followUpOn: followUpDate(0) });
    await seedInquiry({ followUpOn: followUpDate(-3) });
    await seedInquiry({ followUpOn: followUpDate(2) });
    await seedInquiry({ status: 'lost', closedAt: INQUIRY_NOW });
    const res = await get(owner, `${base}/due-count`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ count: 2 });
    expect((await view('due')).inquiries).toHaveLength(2);
    now = new Date(INQUIRY_NOW.getTime() + 2 * 86_400_000);
    expect((await get(owner, `${base}/due-count`)).body.count).toBe(3);
    expect(addDays(INQUIRY_TODAY, 2)).toBe('2026-12-18');
  });
});
