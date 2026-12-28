import { generateKeyPairSync } from 'node:crypto';
import { Types } from 'mongoose';
import request from 'supertest';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { handlePushJob } from './jobs/handlers/push';
import { DeviceToken } from './models/device-token';
import { Notification } from './models/notification';
import { PushSubscription } from './models/push-subscription';
import { User } from './models/user';
import {
  createApnsSender,
  createFcmSender,
  type ApnsPost,
  type NativeSender,
} from './services/native-push';
import { Notifier } from './services/notifier';
import { createPushChannel } from './services/push-channel';
import { TEST_PASSWORD, createUser, emailFor } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { RecordingJobQueue } from './test/recording-queue';

const app = createApp({ env: testEnv() });
const logger = { warn: () => {}, info: () => {} };
const TOKEN_A = 'fcm-token-aaaaaaaaaaaaaaaaaaaa:APA91b';
const TOKEN_I = 'a'.repeat(64);

beforeAll(async () => {
  await connectTestDb();
  await DeviceToken.syncIndexes();
});
afterAll(closeTestDb);
beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    DeviceToken.deleteMany({}),
    Notification.deleteMany({}),
    PushSubscription.deleteMany({}),
  ]);
});

async function nativeSession(role: 'member' | 'trainer' = 'member') {
  await createUser(role);
  const res = await request(app)
    .post('/api/auth/login')
    .set('X-Boss-Client', 'native')
    .send({ email: emailFor(role), password: TEST_PASSWORD });
  return {
    Authorization: `Bearer ${res.body.token as string}`,
    userId: res.body.user.id as string,
  };
}

describe('device tokens (NAT-04)', () => {
  it('registers, moves to whoever signs in next, and unregisters only your own', async () => {
    const member = await nativeSession('member');
    const put = (auth: string, body: object) =>
      request(app).put('/api/push/devices').set('Authorization', auth).send(body);
    expect((await put(member.Authorization, { platform: 'android', token: TOKEN_A })).status).toBe(
      200,
    );
    expect((await put(member.Authorization, { platform: 'android', token: TOKEN_A })).status).toBe(
      200,
    );
    expect(await DeviceToken.countDocuments()).toBe(1);

    const trainer = await nativeSession('trainer');
    await put(trainer.Authorization, { platform: 'android', token: TOKEN_A });
    expect(String((await DeviceToken.findOne())!.userId)).toBe(trainer.userId);

    // the member cannot remove the token that now belongs to the trainer
    await request(app)
      .delete('/api/push/devices')
      .set('Authorization', member.Authorization)
      .send({ token: TOKEN_A });
    expect(await DeviceToken.countDocuments()).toBe(1);
    await request(app)
      .delete('/api/push/devices')
      .set('Authorization', trainer.Authorization)
      .send({ token: TOKEN_A });
    expect(await DeviceToken.countDocuments()).toBe(0);
  });

  it('rejects a bad platform or token, and needs a session', async () => {
    const { Authorization } = await nativeSession();
    const put = (body: object) =>
      request(app).put('/api/push/devices').set('Authorization', Authorization).send(body);
    expect((await put({ platform: 'web', token: TOKEN_A })).status).toBe(400);
    expect((await put({ platform: 'ios', token: 'short' })).status).toBe(400);
    expect((await put({ platform: 'ios', token: `${TOKEN_I}<script>` })).status).toBe(400);
    const anon = request(app).put('/api/push/devices').set('X-Boss-Client', 'native');
    expect((await anon.send({ platform: 'ios', token: TOKEN_I })).status).toBe(401);
  });

  it('says whether native push is configured', async () => {
    const { Authorization } = await nativeSession();
    const res = await request(app)
      .get('/api/push/vapid-public-key')
      .set('Authorization', Authorization);
    expect(res.body.native).toEqual({ android: false, ios: false });
  });
});

describe('push channel to native devices (NAT-04)', () => {
  const userId = new Types.ObjectId();
  const notify = async () => {
    const [id] = await new Notifier(new RecordingJobQueue()).notify(
      [userId.toString()],
      'request_approved',
      { requestId: 'r1', requestType: 'swap', date: '2027-01-05', note: null },
    );
    return id!;
  };
  const run = (id: string, senders: Record<string, NativeSender>, finalAttempt = false) =>
    handlePushJob(
      { notificationId: id },
      { channels: [createPushChannel(testEnv(), undefined, senders)], logger, finalAttempt },
    );
  const pushOf = async (id: string) => (await Notification.findById(id))!.push!;

  it('sends the rendered text and link to Android and iOS devices', async () => {
    await DeviceToken.create([
      { userId, platform: 'android', token: TOKEN_A },
      { userId, platform: 'ios', token: TOKEN_I },
    ]);
    const sent: { to: string; title: string; url: string }[] = [];
    const record: (to: string) => NativeSender = (to) => async (token, text) => {
      sent.push({ to: `${to}:${token}`, title: text.title, url: text.url });
      return 'sent';
    };
    const id = await notify();
    await run(id, { android: record('android'), ios: record('ios') });
    expect(sent).toHaveLength(2);
    expect(sent).toEqual(
      expect.arrayContaining([
        { to: `android:${TOKEN_A}`, title: 'Request approved', url: '/trainer/requests' },
        { to: `ios:${TOKEN_I}`, title: 'Request approved', url: '/trainer/requests' },
      ]),
    );
    expect((await pushOf(id)).status).toBe('sent');
    expect((await DeviceToken.findOne({ token: TOKEN_A }))!.lastSuccessAt).toBeTruthy();
  });

  it('deletes a token the provider reports gone', async () => {
    await DeviceToken.create({ userId, platform: 'ios', token: TOKEN_I });
    const id = await notify();
    await run(id, { ios: async () => 'gone' });
    expect(await DeviceToken.countDocuments()).toBe(0);
    expect((await pushOf(id)).status).toBe('skipped');
  });

  it('retries when a provider fails and nothing was delivered', async () => {
    await DeviceToken.create({ userId, platform: 'android', token: TOKEN_A });
    const id = await notify();
    const boom: NativeSender = async () => {
      throw new Error('fcm 503');
    };
    await expect(run(id, { android: boom })).rejects.toThrow(/503/);
    expect(await DeviceToken.countDocuments()).toBe(1);
  });

  it('skips devices whose platform has no credentials, and is off with none at all', async () => {
    await DeviceToken.create({ userId, platform: 'ios', token: TOKEN_I });
    const id = await notify();
    let called = 0;
    await run(id, {
      android: async () => {
        called++;
        return 'sent';
      },
    });
    expect(called).toBe(0);
    expect((await pushOf(id)).status).toBe('skipped');
    expect(createPushChannel(testEnv()).enabled()).toBe(false);
  });
});

describe('FCM sender', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const cfg = {
    projectId: 'boss-test',
    clientEmail: 'push@boss-test.iam.gserviceaccount.com',
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
  const text = { title: 'Hi', body: 'There', url: '/member/home', tag: 't1' };

  function fakeFetch(sendStatus: number, sendBody = '{}') {
    const calls: { url: string; init: RequestInit }[] = [];
    const impl = async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.startsWith('https://oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'ya29.test', expires_in: 3600 }));
      }
      return new Response(sendBody, { status: sendStatus });
    };
    return { impl, calls };
  }

  it('signs a service-account assertion, caches the access token and sends the message', async () => {
    const { impl, calls } = fakeFetch(200);
    const send = createFcmSender(cfg, impl);
    expect(await send(TOKEN_A, text)).toBe('sent');
    expect(await send(TOKEN_A, text)).toBe('sent');
    expect(calls.filter((c) => c.url.includes('oauth2')).length).toBe(1);
    const assertion = new URLSearchParams(String(calls[0]!.init.body)).get('assertion')!;
    expect(decodeProtectedHeader(assertion).alg).toBe('RS256');
    expect(decodeJwt(assertion)).toMatchObject({
      iss: cfg.clientEmail,
      aud: 'https://oauth2.googleapis.com/token',
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
    });
    const sendCall = calls[1]!;
    expect(sendCall.url).toBe('https://fcm.googleapis.com/v1/projects/boss-test/messages:send');
    expect((sendCall.init.headers as Record<string, string>).Authorization).toBe(
      'Bearer ya29.test',
    );
    expect(JSON.parse(String(sendCall.init.body)).message).toMatchObject({
      token: TOKEN_A,
      notification: { title: 'Hi', body: 'There' },
      data: { url: '/member/home', tag: 't1' },
    });
  });

  it('reports an unregistered token as gone and throws on other errors', async () => {
    expect(await createFcmSender(cfg, fakeFetch(404).impl)(TOKEN_A, text)).toBe('gone');
    expect(
      await createFcmSender(
        cfg,
        fakeFetch(400, '{"error":{"details":[{"errorCode":"UNREGISTERED"}]}}').impl,
      )(TOKEN_A, text),
    ).toBe('gone');
    await expect(createFcmSender(cfg, fakeFetch(500).impl)(TOKEN_A, text)).rejects.toThrow(
      /fcm 500/,
    );
  });
});

describe('APNs sender', () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const cfg = {
    keyId: 'KEY1234567',
    teamId: 'TEAM123456',
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    bundleId: 'com.bossfitness.app',
    production: false,
  };
  const text = { title: 'Hi', body: 'There', url: '/member/home', tag: 'tag-1' };

  it('posts to the sandbox with an ES256 provider token, topic and the link', async () => {
    const seen: Parameters<ApnsPost>[] = [];
    const send = createApnsSender(cfg, async (...args) => {
      seen.push(args);
      return { status: 200, body: '' };
    });
    expect(await send(TOKEN_I, text)).toBe('sent');
    const [host, path, headers, body] = seen[0]!;
    expect(host).toBe('api.sandbox.push.apple.com');
    expect(path).toBe(`/3/device/${TOKEN_I}`);
    expect(headers['apns-topic']).toBe('com.bossfitness.app');
    expect(headers['apns-push-type']).toBe('alert');
    const jwt = headers.authorization!.replace('bearer ', '');
    expect(decodeProtectedHeader(jwt)).toMatchObject({ alg: 'ES256', kid: 'KEY1234567' });
    expect(decodeJwt(jwt).iss).toBe('TEAM123456');
    expect(JSON.parse(body)).toEqual({
      aps: { alert: { title: 'Hi', body: 'There' }, sound: 'default' },
      url: '/member/home',
    });
  });

  it('uses the production host when asked, reports dead tokens gone, and throws on others', async () => {
    let host = '';
    const ok = createApnsSender({ ...cfg, production: true }, async (h) => {
      host = h;
      return { status: 200, body: '' };
    });
    await ok(TOKEN_I, text);
    expect(host).toBe('api.push.apple.com');
    const answer = (status: number, body = '') =>
      createApnsSender(cfg, async () => ({ status, body }))(TOKEN_I, text);
    expect(await answer(410)).toBe('gone');
    expect(await answer(400, '{"reason":"BadDeviceToken"}')).toBe('gone');
    await expect(answer(500)).rejects.toThrow(/apns 500/);
  });
});
