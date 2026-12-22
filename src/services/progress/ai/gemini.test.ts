import { describe, expect, it, vi } from 'vitest';
import type { InsightInput } from '../../../domain/progress/insights';
import { createInsightsAi } from './factory';
import { createGeminiInsights } from './gemini';
import { InsightsAiError } from './types';

const input: InsightInput = {
  lang: 'en',
  attendance: { visits30: 16, visitsPrev30: 12, streak: 18 },
  diet: { logged7: 5, logged30: 20, onGoal7: 3, proteinDays30: 8 },
  goals: { kcal: 2000, proteinG: 100 },
  body: { weeksTracked: 12, weightChangeKg: -3.3, latestWeightKg: 79.1 },
};
const ok = (json: unknown, finishReason = 'STOP') =>
  new Response(
    JSON.stringify({
      candidates: [{ finishReason, content: { parts: [{ text: JSON.stringify(json) }] } }],
      usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 30 },
    }),
    { status: 200 },
  );

describe('Gemini insights client', () => {
  it('sends the key in a header, never the URL, and only the aggregates', async () => {
    const fetchFn = vi.fn(async () => ok({ items: [], nextStep: 'x' }));
    const ai = createGeminiInsights({ apiKey: 'test-key', model: 'm1', fetchFn });
    const out = await ai.generate(input);
    expect(out.usage).toEqual({ in: 90, out: 30 });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/models/m1:generateContent');
    expect(url).not.toContain('test-key');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-key');
    const body = JSON.parse(String(init.body));
    expect(JSON.parse(body.contents[0].parts[0].text)).toEqual(input);
  });

  it('maps a rejected key to unavailable and other failures to failed', async () => {
    const run = (res: Response | Error) =>
      createGeminiInsights({
        apiKey: 'k',
        model: 'm',
        fetchFn: async () => {
          if (res instanceof Error) throw res;
          return res;
        },
      }).generate(input);
    await expect(run(new Response('', { status: 403 }))).rejects.toMatchObject({
      code: 'unavailable',
    });
    await expect(run(new Response('', { status: 500 }))).rejects.toMatchObject({ code: 'failed' });
    await expect(run(new Error('down'))).rejects.toBeInstanceOf(InsightsAiError);
    await expect(run(ok({}, 'SAFETY'))).rejects.toMatchObject({ code: 'failed' });
    await expect(
      run(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{' }] } }] }))),
    ).rejects.toMatchObject({ code: 'failed' });
  });

  it('follows the Diet switch: key on, stub, or off', async () => {
    const logger = { error: () => undefined } as never;
    expect(
      createInsightsAi({ dietAi: 'gemini', GEMINI_API_KEY: 'k', GEMINI_MODEL: 'm' }, logger).mode,
    ).toBe('gemini');
    const stub = createInsightsAi(
      { dietAi: 'stub', GEMINI_API_KEY: undefined, GEMINI_MODEL: 'm' },
      logger,
    );
    expect(stub.mode).toBe('stub');
    expect(JSON.stringify((await stub.generate({ ...input, lang: 'hi' })).raw)).toMatch(
      /[\u0900-\u097F]/,
    );
    const off = createInsightsAi(
      { dietAi: 'off', GEMINI_API_KEY: undefined, GEMINI_MODEL: 'm' },
      logger,
    );
    expect(off.mode).toBe('off');
    await expect(off.generate(input)).rejects.toMatchObject({ code: 'unavailable' });
  });
});
