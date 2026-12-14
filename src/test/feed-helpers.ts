import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { createApp, type AppDeps } from '../app';
import { LocalDiskMediaStore } from '../services/media/local-store';
import { Channel } from '../models/channel';
import { csrfToken, loginAs } from './auth-helpers';
import { createMember, memberAgent } from './buddy-helpers';
import { testEnv } from './helpers';
import { makeJpeg, tempMediaDir } from './media-fixtures';

type Agent = ReturnType<typeof request.agent>;

export { makeJpeg } from './media-fixtures';

/** An app wired to a temporary media folder. Call cleanup() in afterAll. */
export async function feedApp(deps: Partial<AppDeps> = {}) {
  const tmp = await tempMediaDir();
  const store = new LocalDiskMediaStore(tmp.dir, '/media/u');
  const app = createApp({ env: testEnv(), store, ...deps });
  return { app, store, dir: tmp.dir, cleanup: tmp.cleanup };
}

export async function seedChannels() {
  await Channel.syncIndexes();
  await Channel.deleteMany({});
  await Channel.insertMany(
    ['general', 'transformations', 'nutrition', 'challenges'].map((slug, i) => ({
      slug,
      name: slug[0]!.toUpperCase() + slug.slice(1),
      order: i + 1,
    })),
  );
}

/** An adult, active member (the helper default DOB makes them 18+). */
export async function eligibleMember(app: Express, name: string) {
  const user = await createMember(name);
  const agent = await memberAgent(app, name);
  return { user, agent };
}

export async function uploadImage(
  agent: Agent,
  buffer: Buffer,
  kind: 'post' | 'story' | 'event' = 'post',
  opts: { clientId?: string; filename?: string; contentType?: string; url?: string } = {},
) {
  const token = await csrfToken(agent);
  return agent
    .post(opts.url ?? '/api/media/upload')
    .set('X-CSRF-Token', token)
    .field('kind', kind)
    .field('clientId', opts.clientId ?? randomUUID())
    .attach('file', buffer, {
      filename: opts.filename ?? 'photo.jpg',
      contentType: opts.contentType ?? 'image/jpeg',
    });
}

export async function createPost(
  agent: Agent,
  opts: { caption?: string; channel?: string; clientId?: string; mediaId?: string } = {},
) {
  const mediaId = opts.mediaId ?? (await uploadImage(agent, await makeJpeg())).body.media.id;
  const token = await csrfToken(agent);
  return agent
    .post('/api/posts')
    .set('X-CSRF-Token', token)
    .send({
      clientId: opts.clientId ?? randomUUID(),
      mediaId,
      caption: opts.caption ?? '',
      channel: opts.channel ?? 'general',
    });
}

export async function createStory(
  agent: Agent,
  opts: { caption?: string; clientId?: string; mediaId?: string } = {},
) {
  const mediaId =
    opts.mediaId ?? (await uploadImage(agent, await makeJpeg(), 'story')).body.media.id;
  const token = await csrfToken(agent);
  return agent
    .post('/api/stories')
    .set('X-CSRF-Token', token)
    .send({ clientId: opts.clientId ?? randomUUID(), mediaId, caption: opts.caption ?? '' });
}

export async function createComment(
  agent: Agent,
  postId: string,
  opts: { body?: string; parentId?: string; clientId?: string } = {},
) {
  const token = await csrfToken(agent);
  return agent
    .post(`/api/posts/${postId}/comments`)
    .set('X-CSRF-Token', token)
    .send({
      clientId: opts.clientId ?? randomUUID(),
      body: opts.body ?? 'Nice work',
      ...(opts.parentId ? { parentId: opts.parentId } : {}),
    });
}

export async function deleteComment(agent: Agent, postId: string, commentId: string) {
  return agent
    .delete(`/api/posts/${postId}/comments/${commentId}`)
    .set('X-CSRF-Token', await csrfToken(agent));
}

export async function reportContent(
  agent: Agent,
  targetType: 'post' | 'story' | 'comment',
  targetId: string,
  extra: Record<string, unknown> = {},
) {
  return agent
    .post('/api/reports')
    .set('X-CSRF-Token', await csrfToken(agent))
    .send({ targetType, targetId, reason: 'spam', context: 'feed', ...extra });
}

/** A signed-in staff user (owner or admin). Create the user first with createUser. */
export async function staffAgent(app: Express, role: 'owner' | 'admin') {
  return loginAs(app, role);
}
