import { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { addDays } from './domain/roster-rules/week';
import { AuditLog } from './models/audit-log';
import { Notification } from './models/notification';
import { RenewalContact } from './models/renewal-contact';
import { RenewalReminder } from './models/renewal-reminder';
import { User } from './models/user';
import { createUser, loginAs } from './test/auth-helpers';
import {
  FIN_NOW,
  FIN_TODAY,
  clearFinance,
  insertMembership,
  newMember,
  syncFinanceIndexes,
} from './test/finance-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
const app = createApp({ env: testEnv(), clock: () => FIN_NOW });
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let memberAgent: Agent;

beforeAll(async () => {
  await connectTestDb();
  await syncFinanceIndexes();
  for (const r of ['owner', 'admin', 'trainer', 'member'] as const) await createUser(r);
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  memberAgent = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  await clearFinance();
  await AuditLog.deleteMany({});
});

const ago = (n: number) => addDays(FIN_TODAY, -n);
const ahead = (n: number) => addDays(FIN_TODAY, n);
let phoneSeq = 0;
const phone = () => `+9190001${String(++phoneSeq).padStart(5, '0')}`;
/** A member whose latest membership ends `end`. */
async function memberEnding(name: string, end: string, over: Record<string, unknown> = {}) {
  const member = await newMember(name, { phone: phone() });
  const membership = await insertMembership(member.id, end, over);
  return { member, membership };
}
const names = (body: { rows: { member: { firstName: string } }[] }) =>
  body.rows.map((r) => r.member.firstName);

describe('GET /admin/renewals (FIN-10)', () => {
  it('lists due members, soonest end first, from today to 7 days ahead', async () => {
    await memberEnding('Later', ahead(7));
    await memberEnding('Today', FIN_TODAY);
    await memberEnding('Mid', ahead(3));
    await memberEnding('TooFar', ahead(8));
    const res = await owner.get('/api/admin/renewals?view=due');
    expect(res.status).toBe(200);
    expect(names(res.body)).toEqual(['Today', 'Mid', 'Later']);
    expect(res.body.total).toBe(3);
    expect(res.body.rows[0].membership).toMatchObject({
      renewal: 'due',
      state: 'active',
      daysLeft: 0,
      endDate: FIN_TODAY,
    });
    expect(res.body.rows[2].membership.daysLeft).toBe(7);
  });

  it('lists overdue members, most recent end first, from yesterday back to 30 days', async () => {
    await memberEnding('Yesterday', ago(1));
    await memberEnding('Edge30', ago(30));
    await memberEnding('Mid', ago(10));
    await memberEnding('Lapsed', ago(31));
    const res = await owner.get('/api/admin/renewals?view=overdue');
    expect(names(res.body)).toEqual(['Yesterday', 'Mid', 'Edge30']);
    expect(res.body.rows[0].membership).toMatchObject({
      renewal: 'overdue',
      state: 'expired',
      daysLeft: -1,
    });
  });

  it('lists lapsed members, most recent end first, from 31 days back', async () => {
    await memberEnding('Recent', ago(31));
    await memberEnding('Old', ago(200));
    await memberEnding('Overdue', ago(30));
    const res = await owner.get('/api/admin/renewals?view=lapsed');
    expect(names(res.body)).toEqual(['Recent', 'Old']);
    expect(res.body.rows[0].membership.renewal).toBe('lapsed');
  });

  it('defaults to the due view and rejects an unknown view', async () => {
    await memberEnding('Due', ahead(2));
    await memberEnding('Over', ago(2));
    expect(names((await admin.get('/api/admin/renewals')).body)).toEqual(['Due']);
    const bad = await owner.get('/api/admin/renewals?view=all');
    expect(bad.status).toBe(400);
  });

  it('leaves out renewed and voided memberships and members with a later membership', async () => {
    const { member: renewedMember, membership: old } = await memberEnding('Renewed', ago(2));
    await insertMembership(renewedMember.id, ahead(88), {
      kind: 'renewal',
      previousMembershipId: old._id,
      startDate: ago(1),
    });
    await memberEnding('Voided', ago(2), { voidedAt: FIN_NOW, voidReason: 'entered twice' });
    const later = await memberEnding('Later', ago(5));
    await insertMembership(later.member.id, ahead(60)); // a later membership, never linked
    await memberEnding('Stays', ago(3));
    const res = await owner.get('/api/admin/renewals?view=overdue');
    expect(names(res.body)).toEqual(['Stays']);
  });

  it('shows a voided renewal as if it never happened', async () => {
    const { member, membership } = await memberEnding('Back', ago(2));
    await insertMembership(member.id, ahead(88), {
      kind: 'renewal',
      previousMembershipId: membership._id,
      startDate: ago(1),
      voidedAt: FIN_NOW,
      voidReason: 'wrong plan',
    });
    expect(names((await owner.get('/api/admin/renewals?view=overdue')).body)).toEqual(['Back']);
  });

  it('keeps a suspended member in the list, marked suspended', async () => {
    const member = await newMember('Paused', { phone: phone(), status: 'suspended' });
    await insertMembership(member.id, ahead(2));
    const res = await owner.get('/api/admin/renewals?view=due');
    expect(res.body.rows[0].member).toMatchObject({ firstName: 'Paused', status: 'suspended' });
  });

  it('carries the member phone for owner and admin, and the membership money', async () => {
    const { member } = await memberEnding('Aarav', ahead(2));
    const stored = (await User.findById(member.id).select('+phone'))!.phone;
    for (const agent of [owner, admin]) {
      const row = (await agent.get('/api/admin/renewals?view=due')).body.rows[0];
      expect(row.member).toEqual({
        id: member.id,
        firstName: 'Aarav',
        phone: stored,
        status: 'active',
      });
      expect(row.membership).toMatchObject({ pricePaise: 400000, balancePaise: 400000 });
    }
  });

  it('shows the last app reminder that was sent, not skipped or claimed ones', async () => {
    const { member, membership } = await memberEnding('Meera', ago(3));
    const row = (stage: string, status: string, hour: number, message: string | null) => ({
      membershipId: membership._id,
      memberId: member._id,
      stage,
      status,
      message,
      at: new Date(`2026-12-1${hour}T04:00:00Z`),
    });
    await RenewalReminder.insertMany([
      row('d7', 'sent', 0, 'not_configured'),
      row('d3', 'sent', 4, 'not_configured'),
      row('d0', 'skipped', 7, null),
      row('overdue', 'claimed', 8, null),
    ]);
    const res = await owner.get('/api/admin/renewals?view=overdue');
    expect(res.body.rows[0].lastReminder).toEqual({
      stage: 'd3',
      at: '2026-12-14T04:00:00.000Z',
      message: 'not_configured',
    });
  });

  it('has no last reminder or contact for a member nobody reached', async () => {
    await memberEnding('Fresh', ahead(1));
    const [row] = (await owner.get('/api/admin/renewals?view=due')).body.rows;
    expect(row.lastReminder).toBeNull();
    expect(row.lastContact).toBeNull();
  });

  it('turns over at the IST midnight: a membership ending today is overdue from 00:00 IST', async () => {
    await memberEnding('Edge', FIN_TODAY);
    const at = (iso: string) => {
      const a = createApp({ env: testEnv(), clock: () => new Date(iso) });
      return loginAs(a, 'owner');
    };
    const before = await at('2026-12-17T18:29:59Z'); // 23:59:59 IST on the 17th
    const after = await at('2026-12-17T18:30:00Z'); // 00:00 IST on the 18th
    expect(names((await before.get('/api/admin/renewals?view=due')).body)).toEqual(['Edge']);
    expect(names((await after.get('/api/admin/renewals?view=due')).body)).toEqual([]);
    expect(names((await after.get('/api/admin/renewals?view=overdue')).body)).toEqual(['Edge']);
  });

  it('is for owner and admin only', async () => {
    expect((await trainer.get('/api/admin/renewals')).status).toBe(403);
    expect((await memberAgent.get('/api/admin/renewals')).status).toBe(403);
    expect((await request(app).get('/api/admin/renewals')).status).toBe(401);
  });

  it('makes no outbound request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await memberEnding('Aarav', ahead(2));
    await owner.get('/api/admin/renewals?view=due');
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe('GET /admin/renewals/count (FIN-10)', () => {
  it('is due plus overdue; lapsed, renewed and voided members are not counted', async () => {
    await memberEnding('D1', ahead(1));
    await memberEnding('D2', ahead(7));
    await memberEnding('O1', ago(1));
    await memberEnding('L1', ago(31));
    await memberEnding('V1', ahead(1), { voidedAt: FIN_NOW, voidReason: 'x' });
    await memberEnding('F1', ahead(20));
    for (const agent of [owner, admin]) {
      const res = await agent.get('/api/admin/renewals/count');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ due: 2, overdue: 1 });
    }
  });

  it('is zero with nothing to renew, and closed to trainers, members and anonymous', async () => {
    expect((await owner.get('/api/admin/renewals/count')).body).toEqual({ due: 0, overdue: 0 });
    expect((await trainer.get('/api/admin/renewals/count')).status).toBe(403);
    expect((await memberAgent.get('/api/admin/renewals/count')).status).toBe(403);
    expect((await request(app).get('/api/admin/renewals/count')).status).toBe(401);
  });

  it('matches the lists', async () => {
    await memberEnding('D1', ahead(3));
    await memberEnding('O1', ago(4));
    await memberEnding('O2', ago(30));
    const count = (await owner.get('/api/admin/renewals/count')).body;
    const due = (await owner.get('/api/admin/renewals?view=due')).body;
    const overdue = (await owner.get('/api/admin/renewals?view=overdue')).body;
    expect(count).toEqual({ due: due.total, overdue: overdue.total });
  });
});

describe('POST /admin/renewals/:membershipId/contacts (FIN-12)', () => {
  const url = (id: unknown) => `/api/admin/renewals/${String(id)}/contacts`;

  it('logs the tap, shows it as the last contact, and audits ids and the channel only', async () => {
    const { member, membership } = await memberEnding('Aarav', ahead(2));
    const res = await send(admin, 'post', url(membership._id), { channel: 'whatsapp' });
    expect(res.status).toBe(201);
    expect(res.body.contact).toMatchObject({
      membershipId: String(membership._id),
      channel: 'whatsapp',
      by: { firstName: 'admin' },
    });
    const stored = (await RenewalContact.findOne())!;
    expect(String(stored.memberId)).toBe(member.id);
    expect(stored.at).toEqual(FIN_NOW);

    const row = (await owner.get('/api/admin/renewals?view=due')).body.rows[0];
    expect(row.lastContact).toEqual({
      channel: 'whatsapp',
      at: FIN_NOW.toISOString(),
      by: { firstName: 'admin' },
    });

    const logs = await AuditLog.find({ action: 'renewal.contact' }).lean();
    expect(logs).toHaveLength(1);
    expect(logs[0]!.after).toEqual({ membershipId: String(membership._id), channel: 'whatsapp' });
    const dump = JSON.stringify(logs);
    expect(dump).not.toMatch(/Aarav|\+91|9000/);
  });

  it('keeps every tap and shows the newest', async () => {
    const { membership } = await memberEnding('Aarav', ahead(2));
    await send(admin, 'post', url(membership._id), { channel: 'whatsapp' });
    await send(owner, 'post', url(membership._id), { channel: 'sms' });
    expect(await RenewalContact.countDocuments()).toBe(2);
    const row = (await owner.get('/api/admin/renewals?view=due')).body.rows[0];
    expect(row.lastContact.channel).toBe('sms');
    expect(row.lastContact.by.firstName).toBe('owner');
  });

  it('can be logged for an overdue and a lapsed member too', async () => {
    const a = await memberEnding('Over', ago(3));
    const b = await memberEnding('Lapsed', ago(60));
    expect((await send(admin, 'post', url(a.membership._id), { channel: 'call' })).status).toBe(
      201,
    );
    expect((await send(admin, 'post', url(b.membership._id), { channel: 'sms' })).status).toBe(201);
  });

  it('rejects an unknown channel and an empty body', async () => {
    const { membership } = await memberEnding('Aarav', ahead(2));
    expect((await send(admin, 'post', url(membership._id), { channel: 'email' })).status).toBe(400);
    expect((await send(admin, 'post', url(membership._id), {})).status).toBe(400);
    expect(await RenewalContact.countDocuments()).toBe(0);
  });

  it('is 404 for an unknown, malformed or voided membership', async () => {
    const { membership } = await memberEnding('Aarav', ahead(2), {
      voidedAt: FIN_NOW,
      voidReason: 'x',
    });
    for (const id of [new Types.ObjectId(), 'nope', membership._id]) {
      const res = await send(admin, 'post', url(id), { channel: 'sms' });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('membership_not_found');
    }
    expect(await RenewalContact.countDocuments()).toBe(0);
  });

  it('needs staff, a CSRF token, and a session', async () => {
    const { membership } = await memberEnding('Aarav', ahead(2));
    expect((await send(trainer, 'post', url(membership._id), { channel: 'sms' })).status).toBe(403);
    expect((await send(memberAgent, 'post', url(membership._id), { channel: 'sms' })).status).toBe(
      403,
    );
    expect((await admin.post(url(membership._id)).send({ channel: 'sms' })).status).toBe(403); // no CSRF
    expect((await request(app).post(url(membership._id)).send({ channel: 'sms' })).status).toBe(
      403,
    );
    expect(await RenewalContact.countDocuments()).toBe(0);
  });

  it('sends nothing: no outbound request and no notification', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { membership } = await memberEnding('Aarav', ahead(2));
    await send(admin, 'post', url(membership._id), { channel: 'whatsapp' });
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    expect(await Notification.countDocuments()).toBe(0);
  });
});
