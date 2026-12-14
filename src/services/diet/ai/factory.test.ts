import type { Logger } from 'pino';
import { describe, expect, it } from 'vitest';
import { testEnv } from '../../../test/helpers';
import { createNutritionAi } from './factory';
import { DietAiError } from './types';

const log = {} as Logger;
const req = { image: Buffer.from('x'), mimeType: 'image/webp' as const, slot: 'dinner' as const };

describe('nutrition AI factory', () => {
  it('is off without a key or the stub, and then every estimate is unavailable', async () => {
    const ai = createNutritionAi(testEnv({ GEMINI_API_KEY: '' }), log);
    expect(ai).toMatchObject({ mode: 'off', model: null });
    const err = await ai.estimate(req).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DietAiError);
    expect(err).toMatchObject({ code: 'unavailable' });
  });

  it('is the stub with DIET_AI_STUB, returning a fixed estimate with a low-confidence item', async () => {
    const ai = createNutritionAi(testEnv({ DIET_AI_STUB: 'true' }), log);
    expect(ai.mode).toBe('stub');
    const out = await ai.estimate(req);
    if (out.kind !== 'food') throw new Error('expected food');
    expect(out.items.map((i) => i.name)).toEqual([
      'Roti',
      'Dal tadka',
      'Jeera rice',
      'Sabzi (mixed veg)',
    ]);
    expect(out.items.some((i) => i.confidence === 'low')).toBe(true);
    expect(out.note).toBeTruthy();
  });

  it('is Gemini with a key and the configured model', () => {
    const ai = createNutritionAi(
      testEnv({ GEMINI_API_KEY: 'k'.repeat(24), GEMINI_MODEL: 'gemini-3.5-flash' }),
      log,
    );
    expect(ai).toMatchObject({ mode: 'gemini', model: 'gemini-3.5-flash' });
  });
});
