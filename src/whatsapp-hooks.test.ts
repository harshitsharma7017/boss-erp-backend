import { createHmac } from 'node:crypto';
import { Writable } from 'node:stream';
import { Types } from 'mongoose';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { REDACT_PATHS } from './lib/logger';
import { Notification, type WhatsAppStatus } from './models/notification';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { RecordingJobQueue } from './test/recording-queue';

const SECRET = 'app-secret-0123456789';
const VERIFY = 'verify-token-0123456789';
const env = testEnv({
  REDIS_URL: 'redis://127.0.0.1:1', // never connected: the queue is injected
  WHATSAPP_PHONE_NUMBER_ID: '555',
  WHATSAPP_ACCESS_TOKEN: 'token-value',
  WHATSAPP_APP_SECRET: SECRET,
  WHATSAPP_VERIFY_TOKEN: VERIFY,
  WHATSAPP_SEND_TO: '+919000000001',
});

let logs = '';
const logger = pino(
  { redact: { paths: REDACT_PATHS, censor: '[redacted]' } },
  new Writable({
    write(chunk, _enc, done) {
      logs += String(chunk);
      done();
    },
  }),
);
const app = createApp({ env, queue: new RecordingJobQueue(), logger });
const URL = '/api/hooks/whatsapp';

beforeAll(connectTestDb);
afterAll(closeTestDb);
beforeEach(async () => {
  logs = '';
  await Notification.deleteMany({});
});

const make = async (messageId?: string, status: WhatsAppStatus = 'sent') =>
  Notification.create({
    userId: new Types.ObjectId(),
    type: 'request_approved',
    payload: {},
    whatsapp: { status, at: new Date(), ...(messageId ? { messageId } : {}) },
  });
const stateOf = async (id: string) => (await Notification.findById(id))!.whatsapp!;

const event = (id: string, status: string, phoneNumberId = '555', extra: object = {}) => ({
  object: 'whatsapp_business_account',
  entry: [
    {
      id: '777',
      changes: [
        {
          field: 'messages',
          value: {
            metadata: { phone_number_id: phoneNumberId },
            statuses: [{ id, status, recipient_id: '919000000001', ...extra }],
          },
        },
      ],
    },
  ],
});
const sign = (raw: string, secret = SECRET) =>
  `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
const post = (body: unknown, signature?: string) => {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  return request(app)
    .post(URL)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', signature ?? sign(raw))
    .send(raw);
};
const handshake = (token: string) =>
  request(app)
    .get(URL)
    .query({ 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': '<b>42</b>' });

describe('WhatsApp webhook', () => {
  it('WA-01: answers 404 when WhatsApp is off', async () => {
    const off = createApp({ env: testEnv() });
    await request(off).get(URL).expect(404);
    await request(off).post(URL).set('Content-Type', 'application/json').send('{}').expect(404);
  });

  it('WA-13: echoes the challenge as text, and refuses a wrong token', async () => {
    const res = await handshake(VERIFY).expect(200);
    expect(res.text).toBe('<b>42</b>');
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    await handshake('wrong-token-0123456789').expect(403);
    await handshake('').expect(403);
    await request(app).get(URL).expect(403);
  });

  it('keeps the verify token out of the request log', async () => {
    await handshake(VERIFY).expect(200);
    await vi.waitFor(() => expect(logs).toContain('hub.verify_token'));
    expect(logs).not.toContain(VERIFY);
  });

  it('WA-14: a bad or missing signature gets 401 and changes nothing', async () => {
    const n = await make('wamid.1');
    const body = event('wamid.1', 'read');
    await post(body, sign(JSON.stringify(body), 'another-secret-0123456789')).expect(401);
    await post(body, 'sha256=00').expect(401);
    await request(app).post(URL).set('Content-Type', 'application/json').send(body).expect(401);
    await request(app).post(URL).set('Content-Type', 'text/plain').send('x').expect(401);
    expect((await stateOf(n.id)).status).toBe('sent');
  });

  it('WA-15: moves the status forward', async () => {
    const n = await make('wamid.1');
    await post(event('wamid.1', 'delivered')).expect(200);
    await post(event('wamid.1', 'read')).expect(200);
    await post(event('wamid.1', 'delivered')).expect(200);
    expect((await stateOf(n.id)).status).toBe('read');
  });

  it('WA-16: stores a failure without the phone number or recipient', async () => {
    const n = await make('wamid.1');
    const errors = [{ code: 131026, title: 'Undeliverable to 919000000001' }];
    await post(event('wamid.1', 'failed', '555', { errors })).expect(200);
    expect(await stateOf(n.id)).toMatchObject({
      status: 'failed',
      lastError: 'meta_131026 Undeliverable to #',
    });
    expect(logs).not.toContain('919000000001');
  });

  it('WA-15: other numbers, unknown ids, inbound messages and junk change nothing', async () => {
    const n = await make('wamid.1');
    await post(event('wamid.1', 'read', '999')).expect(200);
    await post(event('wamid.unknown', 'read')).expect(200);
    await post({
      entry: [
        {
          changes: [
            { value: { metadata: { phone_number_id: '555' }, messages: [{ id: 'wamid.1' }] } },
          ],
        },
      ],
    }).expect(200);
    for (const junk of ['not json', 'null', '[]', '{"entry":[null,{"changes":"x"}]}']) {
      await post(junk).expect(200);
    }
    expect((await stateOf(n.id)).status).toBe('sent');
  });

  it('looks an unknown id up once more, for a status that beats the job', async () => {
    const n = await make(undefined, 'sending');
    setTimeout(() => {
      void Notification.updateOne(
        { _id: n._id },
        { 'whatsapp.status': 'sent', 'whatsapp.messageId': 'wamid.early' },
      ).exec();
    }, 300);
    await post(event('wamid.early', 'failed')).expect(200);
    expect((await stateOf(n.id)).status).toBe('failed');
  });

  it('answers 500 on a database error, so Meta redelivers', async () => {
    const spy = vi.spyOn(Notification, 'exists').mockImplementation(() => {
      throw new Error('db down');
    });
    await post(event('wamid.1', 'read')).expect(500);
    spy.mockRestore();
  });

  it('answers 413 to an oversized body', async () => {
    await post(' '.repeat(3 * 1024 * 1024 + 1)).expect(413);
  });
});
