import type { InsightInput } from '../../../domain/progress/insights';

export type InsightsAiMode = 'gemini' | 'stub' | 'off';

export interface InsightsDraft {
  /** Unchecked model output; the caller runs `sanitizeInsights` over it. */
  raw: unknown;
  usage: { in: number; out: number };
}

export type InsightsAiErrorCode = 'unavailable' | 'failed';

/** `detail` is for server logs only and never carries the key or any member data. */
export class InsightsAiError extends Error {
  constructor(
    readonly code: InsightsAiErrorCode,
    readonly detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = 'InsightsAiError';
  }
}

/** Short progress insights from aggregates. The same key, model and switch as Diet photo estimates. */
export interface InsightsAi {
  mode: InsightsAiMode;
  model: string | null;
  generate(input: InsightInput, signal?: AbortSignal): Promise<InsightsDraft>;
}
