import type { Logger } from 'pino';
import type { Env } from '../../../config/env';
import { createGeminiInsights } from './gemini';
import { createStubInsights } from './stub';
import { InsightsAiError, type InsightsAi } from './types';

/** The same switch as Diet: a Gemini key turns it on, the stub is for e2e, otherwise it is off. */
export function createInsightsAi(
  env: Pick<Env, 'dietAi' | 'GEMINI_API_KEY' | 'GEMINI_MODEL'>,
  logger: Logger,
): InsightsAi {
  if (env.dietAi === 'gemini' && env.GEMINI_API_KEY) {
    return createGeminiInsights({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, logger });
  }
  if (env.dietAi === 'stub') return createStubInsights();
  return {
    mode: 'off',
    model: null,
    generate: () => Promise.reject(new InsightsAiError('unavailable', 'insights are off')),
  };
}
