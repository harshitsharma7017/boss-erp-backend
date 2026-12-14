import type { Logger } from 'pino';
import {
  GEMINI_ATTEMPT_TIMEOUT_MS,
  GEMINI_MAX_ATTEMPTS,
  GEMINI_MIN_RETRY_BUDGET_MS,
  GEMINI_TOTAL_BUDGET_MS,
} from '../../../domain/diet/constants';
import { sanitizeEstimate } from '../../../domain/diet/estimate';
import type { DietItem } from '../../../domain/diet/totals';
import {
  DietAiError,
  type EstimateOutcome,
  type EstimateRequest,
  type NutritionAi,
  type TokenUsage,
} from './types';
import { ESTIMATE_JSON_SCHEMA, SYSTEM_PROMPT, geminiEstimateSchema, userText } from './prompt';

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
const BLOCKED_FINISH = new Set([
  'SAFETY',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'IMAGE_SAFETY',
  'SPII',
]);

export interface GeminiOptions {
  apiKey: string;
  model: string;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  logger?: Pick<Logger, 'warn' | 'error'>;
}

type Parsed =
  { kind: 'food'; items: DietItem[]; note: string | null } | { kind: 'not_food' | 'unreadable' };

/** An attempt failed in a way that may succeed on the next try. */
class Retryable extends DietAiError {}

interface Response {
  promptFeedback?: { blockReason?: string };
  candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

const usageOf = (r: Response): TokenUsage => ({
  inputTokens: r.usageMetadata?.promptTokenCount ?? 0,
  outputTokens: r.usageMetadata?.candidatesTokenCount ?? 0,
  thoughtTokens: r.usageMetadata?.thoughtsTokenCount ?? 0,
});

/**
 * Plain fetch to generateContent (no SDK). The key goes in the x-goog-api-key header, never the URL,
 * and is never logged. Only the processed image, the slot word and the fixed prompt are sent.
 */
export function createGeminiClient(opts: GeminiOptions): NutritionAi {
  const fetchFn = opts.fetchFn ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const url = `${BASE}/${opts.model}:generateContent`;

  const attempt = async (
    req: EstimateRequest,
    timeoutMs: number,
    parent?: AbortSignal,
  ): Promise<{ outcome: Parsed; usage: TokenUsage }> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const signal = parent ? AbortSignal.any([parent, ctrl.signal]) : ctrl.signal;
    let res: globalThis.Response;
    try {
      res = await fetchFn(url, {
        method: 'POST',
        headers: { 'x-goog-api-key': opts.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [
            {
              role: 'user',
              parts: [
                { inlineData: { mimeType: req.mimeType, data: req.image.toString('base64') } },
                { text: userText(req.slot) },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: 'application/json',
            responseJsonSchema: ESTIMATE_JSON_SCHEMA,
            maxOutputTokens: 2048,
            thinkingConfig: { thinkingLevel: 'minimal' },
          },
        }),
        signal,
      });
    } catch {
      clearTimeout(timer);
      if (parent?.aborted) throw new DietAiError('failed', 'aborted by the caller');
      if (ctrl.signal.aborted) throw new Retryable('timeout', `no answer in ${timeoutMs} ms`);
      throw new Retryable('failed', 'network error');
    }

    try {
      if (!res.ok) {
        const s = res.status;
        if (RETRY_STATUS.has(s)) throw new Retryable('failed', `http ${s}`);
        if (s === 401 || s === 403) {
          opts.logger?.error({ status: s }, 'Gemini key rejected');
          throw new DietAiError('unavailable', `http ${s}`);
        }
        if (s === 404) {
          opts.logger?.error(
            { status: s, model: opts.model },
            'Gemini model not found: check GEMINI_MODEL',
          );
          throw new DietAiError('unavailable', 'http 404');
        }
        throw new DietAiError('failed', `http ${s}`);
      }
      let body: Response;
      try {
        body = (await res.json()) as Response;
      } catch {
        if (parent?.aborted) throw new DietAiError('failed', 'aborted by the caller');
        if (ctrl.signal.aborted) throw new Retryable('timeout', `no answer in ${timeoutMs} ms`);
        throw new Retryable('failed', 'unreadable response');
      }
      const usage = usageOf(body);
      if (body.promptFeedback?.blockReason) {
        throw new DietAiError('blocked', `prompt ${body.promptFeedback.blockReason}`, usage);
      }
      const cand = body.candidates?.[0];
      if (!cand) throw new Retryable('failed', 'no candidate');
      const reason = cand.finishReason;
      if (reason && BLOCKED_FINISH.has(reason)) {
        throw new DietAiError('blocked', `finish ${reason}`, usage);
      }
      if (reason && reason !== 'STOP') throw new Retryable('failed', `finish ${reason}`);
      const text = (cand.content?.parts ?? []).map((p) => p.text ?? '').join('');
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Retryable('failed', 'malformed json');
      }
      const parsed = geminiEstimateSchema.safeParse(json);
      if (!parsed.success) throw new Retryable('failed', 'schema mismatch');
      const s = sanitizeEstimate(parsed.data);
      if (s.verdict === 'food') {
        return { outcome: { kind: 'food', items: s.items, note: s.note }, usage };
      }
      return { outcome: { kind: s.verdict }, usage };
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    mode: 'gemini',
    model: opts.model,
    async estimate(req, signal) {
      const start = now();
      const total: TokenUsage = { inputTokens: 0, outputTokens: 0, thoughtTokens: 0 };
      let last: DietAiError | undefined;
      for (let n = 1; n <= GEMINI_MAX_ATTEMPTS; n++) {
        if (signal?.aborted) throw new DietAiError('failed', 'aborted by the caller', total, n - 1);
        const left = GEMINI_TOTAL_BUDGET_MS - (now() - start);
        try {
          const r = await attempt(req, Math.min(GEMINI_ATTEMPT_TIMEOUT_MS, left), signal);
          total.inputTokens += r.usage.inputTokens;
          total.outputTokens += r.usage.outputTokens;
          total.thoughtTokens += r.usage.thoughtTokens;
          return { ...r.outcome, usage: total, attempts: n } as EstimateOutcome;
        } catch (e) {
          if (!(e instanceof DietAiError)) throw e;
          if (e.usage) {
            total.inputTokens += e.usage.inputTokens;
            total.outputTokens += e.usage.outputTokens;
            total.thoughtTokens += e.usage.thoughtTokens;
          }
          last = new DietAiError(e.code, e.detail, total, n);
          if (!(e instanceof Retryable) || n === GEMINI_MAX_ATTEMPTS) throw last;
          const backoff = 400 + Math.floor(Math.random() * 400);
          if (GEMINI_TOTAL_BUDGET_MS - (now() - start) - backoff < GEMINI_MIN_RETRY_BUDGET_MS) {
            throw last;
          }
          await sleep(backoff);
        }
      }
      throw last ?? new DietAiError('failed', 'no attempt made');
    },
  };
}
