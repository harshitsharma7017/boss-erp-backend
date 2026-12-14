import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGeminiClient } from './gemini';
import { DietAiError } from './types';

const KEY = 'test-key-0123456789-abcdef';
const IMG = Buffer.from('RIFFxxxxWEBPfake');
const req = { image: IMG, mimeType: 'image/webp' as const, slot: 'lunch' as const };

const good = {
  verdict: 'food',
  items: [
    {
      name: ' Roti ',
      portion: '2 medium',
      grams: 80,
      kcal: 240,
      proteinG: 8,
      carbsG: 48,
      fatG: 3,
      confidence: 'high',
      fromLabel: false,
    },
  ],
  note: '',
};
const reply = (payload: unknown, extra: Record<string, unknown> = {}) => ({
  candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(payload) }] } }],
  usageMetadata: { promptTokenCount: 1800, candidatesTokenCount: 400, thoughtsTokenCount: 20 },
  ...extra,
});
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const status = (code: number) => new Response('{"error":{"message":"x"}}', { status: code });

/** Plays the scripted responses in order, recording each call. */
function script(...steps: (Response | Error | 'hang')[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init! });
    const step = steps[calls.length - 1] ?? steps[steps.length - 1]!;
    if (step === 'hang') {
      return new Promise<Response>((_res, rej) =>
        init!.signal!.addEventListener('abort', () => rej(new Error('aborted'))),
      );
    }
    if (step instanceof Error) throw step;
    return step;
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}
const client = (
  fetchFn: typeof fetch,
  logger?: { warn: () => void; error: (o: object, m: string) => void },
) =>
  createGeminiClient({
    apiKey: KEY,
    model: 'gemini-3.5-flash-lite',
    fetchFn,
    sleep: async () => {},
    logger: logger as never,
  });
const fails = async (p: Promise<unknown>) =>
  (await p.then(
    () => null,
    (e) => e,
  )) as DietAiError;

afterEach(() => vi.useRealTimers());

describe('gemini client', () => {
  it('sends the documented request shape and parses the answer', async () => {
    const { fetchFn, calls } = script(ok(reply(good)));
    const out = await client(fetchFn).estimate(req);
    expect(out).toMatchObject({
      kind: 'food',
      attempts: 1,
      usage: { inputTokens: 1800, outputTokens: 400, thoughtTokens: 20 },
    });
    if (out.kind !== 'food') throw new Error('expected food');
    expect(out.items[0]).toMatchObject({ name: 'Roti', confidence: 'high' });

    const { url, init } = calls[0]!;
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
    expect(url).not.toContain('key=');
    expect(url).not.toContain(KEY);
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      'x-goog-api-key': KEY,
      'Content-Type': 'application/json',
    });
    const body = JSON.parse(init.body as string);
    expect(body.systemInstruction.parts[0].text).toContain('gym member in India');
    expect(body.contents).toHaveLength(1);
    expect(body.contents[0].role).toBe('user');
    expect(body.contents[0].parts[0].inlineData).toEqual({
      mimeType: 'image/webp',
      data: IMG.toString('base64'),
    });
    expect(body.contents[0].parts[1].text).toBe('Meal slot: lunch. Estimate this photo.');
    expect(body.generationConfig).toMatchObject({
      responseMimeType: 'application/json',
      maxOutputTokens: 2048,
      thinkingConfig: { thinkingLevel: 'minimal' },
    });
    expect(body.generationConfig.responseJsonSchema.properties.verdict).toBeTruthy();
    // The key is only in the header.
    expect(init.body as string).not.toContain(KEY);
  });

  it('sends the word "other" for a custom meal and nothing else about the member', async () => {
    const { fetchFn, calls } = script(ok(reply(good)));
    await client(fetchFn).estimate({ ...req, slot: 'custom' });
    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body.contents[0].parts[1].text).toBe('Meal slot: other. Estimate this photo.');
    expect(Object.keys(body).sort()).toEqual(['contents', 'generationConfig', 'systemInstruction']);
  });

  it('retries malformed JSON once and then succeeds', async () => {
    const bad = ok({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{nope' }] } }],
    });
    const { fetchFn, calls } = script(bad, ok(reply(good)));
    const out = await client(fetchFn).estimate(req);
    expect(out).toMatchObject({ kind: 'food', attempts: 2 });
    expect(calls).toHaveLength(2);
  });

  it('gives failed after two malformed answers', async () => {
    const bad = () =>
      ok({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '[]' }] } }] });
    const { fetchFn, calls } = script(bad(), bad());
    const err = await fails(client(fetchFn).estimate(req));
    expect(err).toMatchObject({ code: 'failed', attempts: 2 });
    expect(calls).toHaveLength(2);
  });

  it('retries a schema-invalid answer, then fails', async () => {
    const wrong = () => ok(reply({ verdict: 'maybe', items: [], note: '' }));
    const { fetchFn } = script(wrong(), wrong());
    expect(await fails(client(fetchFn).estimate(req))).toMatchObject({ code: 'failed' });
  });

  it('retries MAX_TOKENS', async () => {
    const cut = ok({
      candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"ver' }] } }],
    });
    const { fetchFn } = script(cut, ok(reply(good)));
    expect(await client(fetchFn).estimate(req)).toMatchObject({ kind: 'food', attempts: 2 });
  });

  it('returns not_food and unreadable without items', async () => {
    for (const verdict of ['not_food', 'unreadable'] as const) {
      const { fetchFn } = script(ok(reply({ verdict, items: [], note: '' })));
      expect(await client(fetchFn).estimate(req)).toMatchObject({ kind: verdict, attempts: 1 });
    }
  });

  it('treats food with no usable item as unreadable', async () => {
    const empty = { ...good, items: [{ ...good.items[0], name: ' ' }] };
    const { fetchFn } = script(ok(reply(empty)));
    expect(await client(fetchFn).estimate(req)).toMatchObject({ kind: 'unreadable' });
  });

  it('maps a blocked prompt and a SAFETY finish to blocked, with no retry', async () => {
    const a = script(ok({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }));
    expect(await fails(client(a.fetchFn).estimate(req))).toMatchObject({ code: 'blocked' });
    expect(a.calls).toHaveLength(1);
    const b = script(ok({ candidates: [{ finishReason: 'SAFETY' }] }));
    expect(await fails(client(b.fetchFn).estimate(req))).toMatchObject({ code: 'blocked' });
    expect(b.calls).toHaveLength(1);
  });

  it('retries 503 then succeeds; retries 429', async () => {
    expect(await client(script(status(503), ok(reply(good))).fetchFn).estimate(req)).toMatchObject({
      kind: 'food',
      attempts: 2,
    });
    expect(await client(script(status(429), ok(reply(good))).fetchFn).estimate(req)).toMatchObject({
      kind: 'food',
      attempts: 2,
    });
    const twice = script(status(500), status(500));
    expect(await fails(client(twice.fetchFn).estimate(req))).toMatchObject({ code: 'failed' });
  });

  it('does not retry 400 (failed), 401, 403 and 404 (unavailable)', async () => {
    const cases: [number, string][] = [
      [400, 'failed'],
      [401, 'unavailable'],
      [403, 'unavailable'],
      [404, 'unavailable'],
    ];
    for (const [code, expected] of cases) {
      const s = script(status(code), ok(reply(good)));
      expect(await fails(client(s.fetchFn).estimate(req))).toMatchObject({ code: expected });
      expect(s.calls).toHaveLength(1);
    }
  });

  it('logs a rejected key and a missing model without the key', async () => {
    const error = vi.fn();
    await fails(client(script(status(403)).fetchFn, { warn: vi.fn(), error }).estimate(req));
    await fails(client(script(status(404)).fetchFn, { warn: vi.fn(), error }).estimate(req));
    expect(error.mock.calls[0]![1]).toBe('Gemini key rejected');
    expect(error.mock.calls[1]![1]).toMatch(/GEMINI_MODEL/);
    expect(JSON.stringify(error.mock.calls)).not.toContain(KEY);
  });

  it('puts neither the key nor the image into an error', async () => {
    const err = await fails(client(script(new Error(`boom ${KEY}`)).fetchFn).estimate(req));
    expect(err).toMatchObject({ code: 'failed' });
    expect(`${err.message} ${err.detail}`).not.toContain(KEY);
  });

  it('times out an attempt after 10 s, retries, and gives timeout within the budget', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    const { fetchFn, calls } = script('hang');
    const p = fails(client(fetchFn).estimate(req));
    await vi.advanceTimersByTimeAsync(10_000);
    await vi.advanceTimersByTimeAsync(10_000);
    const err = await p;
    expect(err).toMatchObject({ code: 'timeout', attempts: 2 });
    expect(calls).toHaveLength(2);
    expect(Date.now() - t0).toBeLessThanOrEqual(21_000);
  });

  it('does not retry when the caller aborts', async () => {
    const ctrl = new AbortController();
    const { fetchFn, calls } = script('hang');
    const p = fails(client(fetchFn).estimate(req, ctrl.signal));
    await Promise.resolve();
    ctrl.abort();
    expect(await p).toMatchObject({ code: 'failed' });
    expect(calls).toHaveLength(1);
    const pre = new AbortController();
    pre.abort();
    const s2 = script(ok(reply(good)));
    expect(await fails(client(s2.fetchFn).estimate(req, pre.signal))).toMatchObject({
      code: 'failed',
    });
    expect(s2.calls).toHaveLength(0);
  });
});
