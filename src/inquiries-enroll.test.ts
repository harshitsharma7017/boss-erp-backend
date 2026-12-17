import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { AuditLog } from './models/audit-log';
import { Inquiry } from './models/inquiry';
import { User } from './models/user';
import { createUser, login, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { INQUIRY_NOW, postInquiry, seedInquiry, syncInquiryIndexes } from './test/inquiry-helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
const logLines: string[] = [];
const logger = pino({ level: 'trace' }, { write: (line: string) => void logLines.push(line) });
const app = createApp({ env: testEnv(), logger, clock: () => INQUIRY_NOW });
let owner: Agent;
let admin: Agent;
let memberUser: Awaited<ReturnType<typeof createUser>>;
let trainerUser: Awaited<ReturnType<typeof createUser>>;

const base = '/api/admin/inquiries';
const enrollBody = (over: Record<string, unknown> = {}) => ({
  email: 'ananya@example.com',
  firstName: 'Ananya',
  phone: '+919000500001',
  gender: 'female',
  dateOfBirth: '1998-03-02',
  ...over,
});
const enroll = (agent: Agent, id: string, over: Record<string, unknown> = {}) =>
  send(agent, 'post', `${base}/${id}/enroll`, enrollBody(over));
const makeInquiry = async (over: Record<string, unknown> = {}) =>
  (await postInquiry(admin, { name: 'Ananya Rao', ...over })).body.inquiry.id as string;

beforeAll(async () => {
  await connectTestDb();
  await syncInquiryIndexes();
  await User.syncIndexes();
  await createUser('owner');
  await createUser('admin');
  trainerUser = await createUser('trainer');
  memberUser = await createUser('member');
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
});
afterAll(closeTestDb);
beforeEach(async () => {
  logLines.length = 0;
  await Inquiry.deleteMany({});
  await AuditLog.deleteMany({});
  await User.deleteMany({
    email: { $nin: ['owner', 'admin', 'trainer', 'member'].map((r) => `${r}@boss.test`) },
  });
});
afterEach(() => vi.restoreAllMocks());

describe('POST /admin/inquiries/:id/enroll (INQ-09)', () => {
  it('creates a member through the shared service and closes the inquiry', async () => {
    const id = await makeInquiry({
      email: 'old@example.com',
      gender: 'male',
      dateOfBirth: '1990-01-01',
    });
    const res = await enroll(admin, id);
    expect(res.status).toBe(201);
    expect(res.body.temporaryPassword).toEqual(expect.any(String));
    expect(res.body.user).toMatchObject({
      firstName: 'Ananya',
      email: 'ananya@example.com',
      phone: '+919000500001',
      role: 'member',
      status: 'active',
      mustChangePassword: true,
    });
    expect(res.body.inquiry).toMatchObject({
      id,
      status: 'enrolled',
      phone: null,
      email: null,
      gender: null,
      dateOfBirth: null,
      followUpOn: null,
      due: null,
      name: 'Ananya Rao',
      member: { id: res.body.user.id, firstName: 'Ananya' },
      match: null,
    });
    const user = (await User.findById(res.body.user.id).select('+passwordHash +phone'))!;
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    expect(user.role).toBe('member');
    expect(user.gender).toBe('female');
    expect(user.dateOfBirth!.toISOString()).toBe('1998-03-02T00:00:00.000Z');
    const row = (await Inquiry.findById(id).lean())!;
    expect(row).toMatchObject({
      status: 'enrolled',
      open: false,
      phone: null,
      email: null,
      gender: null,
      dateOfBirth: null,
      followUpOn: null,
      purgeAt: null,
      name: 'Ananya Rao',
    });
    expect(String(row.userId)).toBe(res.body.user.id);
    expect(row.closedAt!.toISOString()).toBe(INQUIRY_NOW.toISOString());
  });

  it('audits user.create and inquiry.enroll with ids only', async () => {
    const id = await makeInquiry();
    const res = await enroll(admin, id);
    const created = await AuditLog.findOne({ action: 'user.create' }).lean();
    expect(created!.after).toEqual({
      email: 'ananya@example.com',
      role: 'member',
      firstName: 'Ananya',
    });
    const enrolled = await AuditLog.find({ action: 'inquiry.enroll' }).lean();
    expect(enrolled).toHaveLength(1);
    expect(enrolled[0]).toMatchObject({ entity: 'inquiry', after: { userId: res.body.user.id } });
    expect(String(enrolled[0]!.entityId)).toBe(id);
  });

  it('lets the new member sign in with the temporary password and change it', async () => {
    const id = await makeInquiry();
    const res = await enroll(owner, id);
    const agent = request.agent(app);
    const signIn = await login(agent, 'ananya@example.com', res.body.temporaryPassword);
    expect(signIn.status).toBe(200);
    expect(signIn.body.mustChangePassword).toBe(true);
  });

  it('removes the inquiry from Due and Open and lists it under Enrolled', async () => {
    const id = await makeInquiry({ followUpOn: '2026-12-16' });
    await enroll(admin, id);
    expect((await admin.get(`${base}?view=due`)).body.inquiries).toHaveLength(0);
    expect((await admin.get(`${base}?view=open`)).body.inquiries).toHaveLength(0);
    const enrolled = (await admin.get(`${base}?view=enrolled`)).body.inquiries;
    expect(enrolled).toHaveLength(1);
    expect(enrolled[0]).toMatchObject({ id, phone: null, email: null, status: 'enrolled' });
    expect((await admin.get(`${base}/due-count`)).body.count).toBe(0);
  });

  it('forces the member role whatever the body says', async () => {
    const id = await makeInquiry();
    const res = await enroll(admin, id, { role: 'admin' });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('member');
  });

  it('validates the body and the id', async () => {
    const id = await makeInquiry();
    for (const over of [
      { email: 'nope' },
      { phone: '12345' },
      { firstName: '' },
      { email: undefined },
    ]) {
      const res = await enroll(admin, id, over);
      expect(res.status, JSON.stringify(over)).toBe(400);
      expect(res.body.error.code).toBe('validation_error');
    }
    expect(await User.countDocuments({ role: 'member' })).toBe(1);
    expect((await enroll(admin, '64b000000000000000000000')).status).toBe(404);
  });

  it('leaves no user when the inquiry cannot be closed (atomic)', async () => {
    const id = await makeInquiry();
    vi.spyOn(Inquiry, 'updateOne').mockResolvedValueOnce({ matchedCount: 0 } as never);
    const res = await enroll(admin, id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('inquiry_closed');
    expect(await User.countDocuments({ email: 'ananya@example.com' })).toBe(0);
    expect(
      await AuditLog.countDocuments({ action: { $in: ['user.create', 'inquiry.enroll'] } }),
    ).toBe(0);
    expect((await Inquiry.findById(id))!.status).toBe('new');
  });

  it('creates exactly one user when two staff enrol at once', async () => {
    const id = await makeInquiry();
    const results = await Promise.all([enroll(admin, id), enroll(owner, id)]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(1);
    expect(await User.countDocuments({ email: 'ananya@example.com' })).toBe(1);
    expect((await Inquiry.findById(id))!.status).toBe('enrolled');
  });
});

describe('enrol duplicates (INQ-10)', () => {
  it('names an existing member with the same mobile (so staff can Link)', async () => {
    const id = await makeInquiry();
    const res = await enroll(admin, id, { phone: '+919000000004' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'member_exists',
      member: { id: String(memberUser._id), firstName: 'member' },
    });
    expect((await Inquiry.findById(id))!.status).toBe('new');
  });

  it('names an existing member with the same email', async () => {
    const id = await makeInquiry();
    const res = await enroll(admin, id, { email: 'member@boss.test' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('member_exists');
    expect(res.body.error.member.id).toBe(String(memberUser._id));
  });

  it('reveals nothing about a staff account', async () => {
    const id = await makeInquiry();
    for (const over of [
      { phone: '+919000000003' },
      { email: 'trainer@boss.test' },
      { email: 'owner@boss.test' },
    ]) {
      const res = await enroll(admin, id, over);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('contact_in_use');
      expect(Object.keys(res.body.error).sort()).toEqual(['code', 'message']);
      expect(JSON.stringify(res.body)).not.toMatch(new RegExp(String(trainerUser._id)));
    }
  });

  it('answers already_enrolled with the user id, and inquiry_closed for a lost one', async () => {
    const id = await makeInquiry();
    const first = await enroll(admin, id);
    const again = await enroll(admin, id, { email: 'other@example.com', phone: '+919000500002' });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({
      code: 'already_enrolled',
      userId: first.body.user.id,
    });
    const lost = await makeInquiry();
    await send(admin, 'post', `${base}/${lost}/lose`, { reason: 'price' });
    const res = await enroll(admin, lost, { email: 'x@example.com', phone: '+919000500003' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('inquiry_closed');
  });

  it('turns an insert race with the pre-check into contact_in_use', async () => {
    const id = await makeInquiry();
    await createUser('member', {
      email: 'race@boss.test',
      phone: '+919000500009',
      firstName: 'Race',
    });
    vi.spyOn(User, 'find').mockReturnValueOnce({
      select: () => ({ lean: async () => [] }),
    } as never);
    const res = await enroll(admin, id, { email: 'race@boss.test', phone: '+919000500010' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('contact_in_use');
    expect((await Inquiry.findById(id))!.status).toBe('new');
    expect(await AuditLog.countDocuments({ action: 'inquiry.enroll' })).toBe(0);
  });
});

describe('match and link (INQ-11)', () => {
  it('shows the existing member as match on an open inquiry, by mobile or email', async () => {
    const byPhone = await makeInquiry({ phone: '+919000000004' });
    const byEmail = await makeInquiry({ email: 'member@boss.test' });
    for (const id of [byPhone, byEmail]) {
      const { inquiry } = (await admin.get(`${base}/${id}`)).body;
      expect(inquiry.match).toEqual({ id: String(memberUser._id), firstName: 'member' });
    }
  });

  it('shows no match for a staff account or a stranger', async () => {
    const staff = await makeInquiry({ phone: '+919000000003', email: 'trainer@boss.test' });
    const none = await makeInquiry();
    expect((await admin.get(`${base}/${staff}`)).body.inquiry.match).toBeNull();
    expect((await admin.get(`${base}/${none}`)).body.inquiry.match).toBeNull();
  });

  it('links the matching member: enrolled, linked, contact cleared, no user created', async () => {
    const id = await makeInquiry({ phone: '+919000000004', email: 'member@boss.test' });
    const before = await User.countDocuments({});
    const res = await send(admin, 'post', `${base}/${id}/link`, { userId: String(memberUser._id) });
    expect(res.status).toBe(200);
    expect(res.body.inquiry).toMatchObject({
      status: 'enrolled',
      phone: null,
      email: null,
      member: { id: String(memberUser._id), firstName: 'member' },
      match: null,
    });
    expect(await User.countDocuments({})).toBe(before);
    const row = (await Inquiry.findById(id).lean())!;
    expect(String(row.userId)).toBe(String(memberUser._id));
    expect(row).toMatchObject({ open: false, phone: null, email: null, purgeAt: null });
    const rows = await AuditLog.find({ action: 'inquiry.link' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toEqual({ userId: String(memberUser._id) });
    expect(await AuditLog.countDocuments({ action: 'user.create' })).toBe(0);
  });

  it('refuses any user other than the current match', async () => {
    const id = await makeInquiry({ phone: '+919000000004' });
    for (const userId of [String(trainerUser._id), '64b000000000000000000000', 'nope']) {
      const res = await send(admin, 'post', `${base}/${id}/link`, { userId });
      expect(res.status, userId).toBe(409);
      expect(res.body.error.code).toBe('link_not_allowed');
    }
    const none = await makeInquiry();
    const res = await send(admin, 'post', `${base}/${none}/link`, {
      userId: String(memberUser._id),
    });
    expect(res.body.error.code).toBe('link_not_allowed');
    expect((await Inquiry.findById(id))!.status).toBe('new');
    expect((await send(admin, 'post', `${base}/${id}/link`, {})).status).toBe(400);
  });

  it('answers already_enrolled or inquiry_closed on a closed inquiry', async () => {
    const id = await makeInquiry({ phone: '+919000000004' });
    await send(admin, 'post', `${base}/${id}/link`, { userId: String(memberUser._id) });
    const again = await send(admin, 'post', `${base}/${id}/link`, {
      userId: String(memberUser._id),
    });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({
      code: 'already_enrolled',
      userId: String(memberUser._id),
    });
    const lost = await seedInquiry({ status: 'lost', closedAt: INQUIRY_NOW });
    const res = await send(admin, 'post', `${base}/${lost._id}/link`, {
      userId: String(memberUser._id),
    });
    expect(res.body.error.code).toBe('inquiry_closed');
  });
});

describe('the temporary password is shown once (INQ-12)', () => {
  it('is in the enrol response only', async () => {
    const id = await makeInquiry({ name: 'Zorba Quinn', email: 'zq@example.com' });
    const res = await enroll(admin, id, { email: 'zq-member@example.com', phone: '+919000500020' });
    const pw = res.body.temporaryPassword as string;
    expect(pw.length).toBeGreaterThan(8);

    const stored = JSON.stringify([
      await Inquiry.find({}).lean(),
      await AuditLog.find({}).lean(),
      await User.find({}).select('+passwordHash +phone').lean(),
    ]);
    expect(stored).not.toContain(pw);

    const later = JSON.stringify([
      (await admin.get(`${base}/${id}`)).body,
      (await admin.get(`${base}?view=enrolled`)).body,
      (await admin.get('/api/users')).body,
    ]);
    expect(later).not.toContain(pw);
  });

  it('and personal data and the password are not logged', async () => {
    const id = await makeInquiry({
      name: 'Zorba Quinn',
      phone: '+919000500030',
      notes: 'secret note',
    });
    const res = await enroll(admin, id, {
      email: 'zq2@example.com',
      phone: '+919000500031',
      firstName: 'Zorba',
    });
    const logs = logLines.join('\n');
    expect(logs).toContain('/api/admin/inquiries');
    for (const secret of [
      res.body.temporaryPassword,
      'Zorba',
      'Quinn',
      '9000500030',
      '9000500031',
      'zq2@example.com',
      'secret note',
    ]) {
      expect(logs, secret).not.toContain(secret);
    }
  });
});

describe('RBAC on enrol and link', () => {
  it('is closed to trainers and members and needs a CSRF token', async () => {
    const id = await makeInquiry();
    for (const role of ['trainer', 'member'] as const) {
      const agent = await loginAs(app, role);
      expect((await enroll(agent, id)).status).toBe(403);
      expect(
        (await send(agent, 'post', `${base}/${id}/link`, { userId: randomUUID() })).status,
      ).toBe(403);
    }
    expect((await admin.post(`${base}/${id}/enroll`).send(enrollBody())).status).toBe(403);
    expect((await Inquiry.findById(id))!.status).toBe('new');
  });
});
