import type { Logger } from 'pino';
import type { Env } from '../../../config/env';
import { createGeminiClient } from './gemini';
import { createStubClient } from './stub';
import { DietAiError, type NutritionAi } from './types';

/** Picks the client from the environment. No key and no stub means AI is off: the app still starts. */
export function createNutritionAi(
  env: Pick<Env, 'dietAi' | 'GEMINI_API_KEY' | 'GEMINI_MODEL'>,
  logger: Logger,
): NutritionAi {
  if (env.dietAi === 'gemini' && env.GEMINI_API_KEY) {
    return createGeminiClient({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, logger });
  }
  if (env.dietAi === 'stub') return createStubClient();
  return {
    mode: 'off',
    model: null,
    estimate: () => Promise.reject(new DietAiError('unavailable', 'photo estimates are off')),
  };
}
