import { describe, expect, it, vi } from 'vitest';
import { createWhatsAppSender, type FetchLike } from './client';

const TOKEN = 'EAAG-secret-token';
const cfg = { phoneNumberId: '555', accessToken: TOKEN };
const template = { name: 'boss_shift_changed' as const, params: ['Tue 5 Jan 2027', 'Day off'] };
const reply = (status: number, body: unknown) => async () =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const send = (fetchImpl: FetchLike) =>
  createWhatsAppSender(cfg, fetchImpl)('+919000000001', template);
const throws = (err: unknown) => async (): Promise<Response> => {
  throw err;
};
const netError = (code: string) => new TypeError('fetch failed', { cause: { code } });

describe('WhatsApp client', () => {
  it('WA-04: posts the template, with the token in the header only', async () => {
    const fetchImpl = vi.fn<FetchLike>(reply(200, { messages: [{ id: 'wamid.1' }] }));
    expect(await send(fetchImpl)).toEqual({ kind: 'accepted', messageId: 'wamid.1' });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://graph.facebook.com/v27.0/555/messages');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(`${url}${init.body as string}`).not.toContain(TOKEN);
    expect(JSON.parse(init.body as string)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '+919000000001',
      type: 'template',
      template: {
        name: 'boss_shift_changed',
        language: { code: 'en' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'Tue 5 Jan 2027' },
              { type: 'text', text: 'Day off' },
            ],
          },
        ],
      },
    });
  });

  it.each([2, 4, 80007, 130429, 131000, 131016, 131056, 131057, 133004, 2494100])(
    'WA-08: retries Meta code %i',
    async (code) => {
      expect(await send(reply(400, { error: { code, message: 'x' } }))).toMatchObject({
        kind: 'retry',
        error: `meta_${code} x`,
      });
    },
  );

  it('WA-08: retries 429 and 5xx that carry an error code', async () => {
    for (const status of [429, 500, 503]) {
      expect((await send(reply(status, { error: { code: 1 } }))).kind).toBe('retry');
    }
  });

  it.each(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH'])(
    'WA-08: retries when the connection was never made (%s)',
    async (code) => {
      expect(await send(throws(netError(code)))).toEqual({ kind: 'retry', error: code });
    },
  );

  it('WA-08: retries a connect timeout', async () => {
    expect((await send(throws(netError('UND_ERR_CONNECT_TIMEOUT')))).kind).toBe('retry');
  });

  it('WA-08: never retries an unclear result', async () => {
    const timeout = new DOMException('slow', 'TimeoutError');
    expect(await send(throws(timeout))).toEqual({ kind: 'failed', error: 'timeout' });
    for (const code of ['ECONNRESET', 'UND_ERR_SOCKET', 'ETIMEDOUT']) {
      expect(await send(throws(netError(code)))).toEqual({
        kind: 'failed',
        error: 'network_error',
      });
    }
    expect(await send(reply(502, '<html>bad gateway</html>'))).toEqual({
      kind: 'failed',
      error: 'http_502',
    });
    expect((await send(reply(500, {}))).kind).toBe('failed');
    expect(await send(reply(200, {}))).toEqual({ kind: 'failed', error: 'no_message_id' });
    expect((await send(reply(400, { error: { code: 131030 } }))).kind).toBe('failed');
    expect((await send(reply(401, { error: { code: 190 } }))).kind).toBe('failed');
    expect((await send(reply(400, { error: { code: 1 } }))).kind).toBe('failed');
  });

  it('keeps phone numbers, error_data and the token out of the error', async () => {
    const result = await send(
      reply(400, {
        error: {
          code: 2494100,
          message: `Bad number +91 90000-00001 and 919000000001 ${'z'.repeat(200)}`,
          error_data: { details: '+919000000001' },
        },
      }),
    );
    const error = (result as { error: string }).error;
    expect(error).toMatch(/^meta_2494100 Bad number # and # z/);
    expect(error.length).toBeLessThanOrEqual(120);
    const thrown = await send(throws(new TypeError(`bad header Bearer ${TOKEN}`)));
    expect(JSON.stringify(thrown)).not.toContain(TOKEN);
  });
});
