import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { CLUB_SETTINGS_DEFAULT, clubSettingsSchema } from './contract';
import { AuditLog } from './models/audit-log';
import { ClubSettingsModel } from './models/club-settings';
import { loadClubSettings } from './services/club-settings';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
const app = createApp({ env: testEnv() });
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let member: Agent;

beforeAll(async () => {
  await connectTestDb();
  await ClubSettingsModel.syncIndexes();
  for (const r of ['owner', 'admin', 'trainer', 'member'] as const) await createUser(r);
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  await ClubSettingsModel.deleteMany({});
  await AuditLog.deleteMany({});
});

describe('club settings (RB-47)', () => {
  it('reads the defaults when nothing was saved', async () => {
    const res = await owner.get('/api/admin/club-settings');
    expect(res.status).toBe(200);
    expect(clubSettingsSchema.parse(res.body)).toEqual(CLUB_SETTINGS_DEFAULT);
    expect(res.body).toEqual({ leaderboardNames: true, staffQrMode: 'both', memberPass: true });
  });

  it('is owner only: admin, trainer and member get 403 on both methods', async () => {
    for (const agent of [admin, trainer, member]) {
      expect((await agent.get('/api/admin/club-settings')).status).toBe(403);
      const patch = await send(agent, 'patch', '/api/admin/club-settings', { memberPass: false });
      expect(patch.status).toBe(403);
    }
    expect(await ClubSettingsModel.countDocuments()).toBe(0);
  });

  it('saves a partial change, keeps the rest, and persists it', async () => {
    const res = await send(owner, 'patch', '/api/admin/club-settings', {
      staffQrMode: 'rotating',
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      leaderboardNames: true,
      staffQrMode: 'rotating',
      memberPass: true,
    });
    await send(owner, 'patch', '/api/admin/club-settings', { leaderboardNames: false });
    expect(await loadClubSettings()).toEqual({
      leaderboardNames: false,
      staffQrMode: 'rotating',
      memberPass: true,
    });
    expect(await ClubSettingsModel.countDocuments()).toBe(1);
  });

  it('rejects an empty body, an unknown key and a bad mode with 400', async () => {
    for (const body of [{}, { nope: true }, { staffQrMode: 'wall' }, { memberPass: 'yes' }]) {
      expect((await send(owner, 'patch', '/api/admin/club-settings', body)).status).toBe(400);
    }
  });

  it('audits key names and enum or boolean values only, and nothing for a no-op', async () => {
    await send(owner, 'patch', '/api/admin/club-settings', {
      staffQrMode: 'static',
      memberPass: false,
    });
    const rows = await AuditLog.find({ action: 'club_settings.update' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      entity: 'club_settings',
      before: CLUB_SETTINGS_DEFAULT,
      after: {
        changed: ['staffQrMode', 'memberPass'],
        settings: { leaderboardNames: true, staffQrMode: 'static', memberPass: false },
      },
    });
    // The same values again change nothing and write no audit row.
    await send(owner, 'patch', '/api/admin/club-settings', { staffQrMode: 'static' });
    expect(await AuditLog.countDocuments({ action: 'club_settings.update' })).toBe(1);
  });
});
