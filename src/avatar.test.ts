import { readFile } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from './models/audit-log';
import { Media } from './models/media';
import { User } from './models/user';
import { assertNoPhone } from './test/assert-no-phone';
import { createUser, csrfToken, loginAs, TEST_PASSWORD } from './test/auth-helpers';
import { feedApp, makeJpeg } from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';
import { fakePdf, makePng } from './test/media-fixtures';

type Agent = ReturnType<typeof request.agent>;

let ctx: Awaited<ReturnType<typeof feedApp>>;
beforeAll(async () => {
  await connectTestDb();
  ctx = await feedApp();
});
afterAll(async () => {
  await ctx.cleanup();
  await closeTestDb();
});
beforeEach(async () => {
  await Media.deleteMany({});
  await User.deleteMany({});
  await AuditLog.deleteMany({});
  await createUser('member');
  await createUser('trainer');
});

async function put(agent: Agent, buf: Buffer, contentType = 'image/jpeg') {
  const token = await csrfToken(agent);
  return agent
    .put('/api/users/me/avatar')
    .set('X-CSRF-Token', token)
    .attach('file', buf, { filename: 'me.jpg', contentType });
}
async function del(agent: Agent) {
  const token = await csrfToken(agent);
  return agent.delete('/api/users/me/avatar').set('X-CSRF-Token', token);
}
const exists = (key: string) =>
  readFile(path.join(ctx.dir, key)).then(
    () => true,
    () => false,
  );

describe('PUT /api/users/me/avatar', () => {
  it('stores one square 512 px WebP, returns avatarUrl on /me, strips EXIF and audits', async () => {
    const agent = await loginAs(ctx.app, 'member');
    expect((await agent.get('/api/auth/me')).body.user.avatarUrl).toBeNull();
    const src = await makeJpeg({ w: 1600, h: 900, noise: true, exifGps: true, quality: 30 });
    const res = await put(agent, src);
    expect(res.status).toBe(200);
    const url: string = res.body.user.avatarUrl;
    expect(url).toMatch(/^\/media\/u\/avatar\/\d{4}\/\d{2}\/[\w-]+\/full\.webp$/);
    expect((await agent.get('/api/auth/me')).body.user.avatarUrl).toBe(url);
    const key = url.replace('/media/u/', '');
    const buf = await readFile(path.join(ctx.dir, key));
    const meta = await sharp(buf).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 512, 512]);
    expect(meta.exif).toBeUndefined();
    expect(buf.includes(Buffer.from('Secret-1'))).toBe(false);
    // One file only: the thumb and medium variants are the same key.
    const row = (await Media.findOne({ kind: 'avatar' }).lean())!;
    expect(new Set(Object.values(row.variants!).map((v) => v!.key)).size).toBe(1);
    expect(row.status).toBe('attached');
    const entry = await AuditLog.findOne({ action: 'user.update_avatar' }).lean();
    expect(entry?.after).toEqual({ hasAvatar: true });
    // The session payload keeps the user's own phone and adds no other contact fields.
    expect(Object.keys(res.body.user).sort()).toEqual([
      'avatarUrl',
      'email',
      'firstName',
      'gym',
      'id',
      'phone',
      'role',
    ]);
  });

  it('works for staff too, and replacing deletes the old files and row', async () => {
    const agent = await loginAs(ctx.app, 'trainer');
    const first = await put(agent, await makeJpeg({ w: 500, h: 500 }));
    expect(first.status).toBe(200);
    const oldKey = first.body.user.avatarUrl.replace('/media/u/', '');
    const second = await put(agent, await makePng(400, 400), 'image/png');
    expect(second.status).toBe(200);
    expect(second.body.user.avatarUrl).not.toBe(first.body.user.avatarUrl);
    expect(await exists(oldKey)).toBe(false);
    expect(await Media.countDocuments({ kind: 'avatar' })).toBe(1);
    expect(await exists(second.body.user.avatarUrl.replace('/media/u/', ''))).toBe(true);
  });

  it('rejects other file types, whatever the header says', async () => {
    const agent = await loginAs(ctx.app, 'member');
    const res = await put(agent, fakePdf(), 'image/jpeg');
    expect([res.status, res.body.error.code]).toEqual([415, 'unsupported_image']);
    expect(await Media.countDocuments()).toBe(0);
  });

  it('rejects a file above 8 MiB, a missing file and a tiny image', async () => {
    const agent = await loginAs(ctx.app, 'member');
    const big = await put(agent, Buffer.alloc(8 * 1024 * 1024 + 1));
    expect([big.status, big.body.error.code]).toEqual([413, 'file_too_large']);
    const token = await csrfToken(agent);
    const none = await agent.put('/api/users/me/avatar').set('X-CSRF-Token', token);
    expect([none.status, none.body.error.code]).toEqual([400, 'missing_file']);
    const tiny = await put(agent, await makeJpeg({ w: 64, h: 64 }));
    expect(tiny.status).toBe(422);
    expect((await User.findOne({ role: 'member' }))!.avatarMediaId).toBeNull();
  });

  it('needs a session and a CSRF token; there is no way to name another user', async () => {
    const anonAgent = request.agent(ctx.app);
    const anonToken = await csrfToken(anonAgent);
    const anon = await anonAgent.put('/api/users/me/avatar').set('X-CSRF-Token', anonToken);
    expect(anon.status).toBe(401);
    const agent = await loginAs(ctx.app, 'member');
    const noCsrf = await agent
      .put('/api/users/me/avatar')
      .attach('file', await makeJpeg({ w: 500, h: 500 }), 'a.jpg');
    expect(noCsrf.status).toBe(403);
    // A path or body id is ignored: only the signed-in user changes.
    const trainer = (await User.findOne({ role: 'trainer' }))!;
    const token = await csrfToken(agent);
    const other = await agent
      .put(`/api/users/${trainer.id}/avatar`)
      .set('X-CSRF-Token', token)
      .attach('file', await makeJpeg({ w: 500, h: 500 }), 'a.jpg');
    expect(other.status).toBe(403); // /users/* is owner and admin only
    await agent
      .put('/api/users/me/avatar')
      .set('X-CSRF-Token', token)
      .field('userId', trainer.id)
      .attach('file', await makeJpeg({ w: 500, h: 500 }), 'a.jpg');
    expect((await User.findById(trainer.id))!.avatarMediaId).toBeNull();
    expect((await User.findOne({ role: 'member' }))!.avatarMediaId).not.toBeNull();
  });

  it('is not blocked for a member under a feed restriction, and holds no phone in avatarUrl', async () => {
    await User.updateOne({ role: 'member' }, { feedRestrictedAt: new Date() });
    const agent = await loginAs(ctx.app, 'member');
    const res = await put(agent, await makeJpeg({ w: 500, h: 500 }));
    expect(res.status).toBe(200);
    assertNoPhone(res.body.user.avatarUrl);
  });
});

describe('DELETE /api/users/me/avatar', () => {
  it('removes the photo, its files and its row, and audits; a second delete is a no-op', async () => {
    const agent = await loginAs(ctx.app, 'member');
    const up = await put(agent, await makeJpeg({ w: 500, h: 500 }));
    const key = up.body.user.avatarUrl.replace('/media/u/', '');
    const res = await del(agent);
    expect(res.status).toBe(200);
    expect(res.body.user.avatarUrl).toBeNull();
    expect((await agent.get('/api/auth/me')).body.user.avatarUrl).toBeNull();
    expect(await exists(key)).toBe(false);
    expect(await Media.countDocuments({ kind: 'avatar' })).toBe(0);
    expect(await AuditLog.countDocuments({ action: 'user.remove_avatar' })).toBe(1);
    expect((await del(agent)).status).toBe(200);
    expect(await AuditLog.countDocuments({ action: 'user.remove_avatar' })).toBe(1);
  });

  it('needs a session', async () => {
    const anon = request.agent(ctx.app);
    const token = await csrfToken(anon);
    const res = await anon.delete('/api/users/me/avatar').set('X-CSRF-Token', token);
    expect(res.status).toBe(401);
  });
});

describe('sign-in', () => {
  it('login returns avatarUrl for the user themself', async () => {
    const agent = await loginAs(ctx.app, 'member');
    await put(agent, await makeJpeg({ w: 500, h: 500 }));
    const fresh = request.agent(ctx.app);
    const token = await csrfToken(fresh);
    const login = await fresh
      .post('/api/auth/login')
      .set('X-CSRF-Token', token)
      .send({ email: 'member@boss.test', password: TEST_PASSWORD });
    expect(login.body.user.avatarUrl).toMatch(/^\/media\/u\/avatar\//);
  });
});
