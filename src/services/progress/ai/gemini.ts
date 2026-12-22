import type { Logger } from 'pino';
import type { InsightInput } from '../../../domain/progress/insights';
import { InsightsAiError, type InsightsAi } from './types';

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
export const INSIGHTS_TIMEOUT_MS = 20_000;

export const INSIGHTS_SYSTEM_PROMPT = [
  'You are a supportive gym coach writing short progress notes for one gym member.',
  'You get only aggregate numbers: visits, streak, diet logging, goals and weight trend.',
  'Write at most 3 items, each one plain sentence under 180 characters, plus one concrete next step.',
  'Use only the numbers given. No medical claims, no diagnoses, no supplements, no links, no contact details.',
  'Write in the language given by "lang": "en" is English, "hi" is simple Hindi in Devanagari.',
  'Areas: attendance, diet, body or general.',
].join(' ');

const JSON_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        properties: {
          area: { type: 'string', enum: ['attendance', 'diet', 'body', 'general'] },
          text: { type: 'string' },
        },
        required: ['area', 'text'],
      },
    },
    nextStep: { type: 'string' },
  },
  required: ['items', 'nextStep'],
};

interface GeminiResponse {
  candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}

/**
 * One generateContent call (no SDK, no retries: the member can ask again). The key goes in the
 * x-goog-api-key header and is never logged. Only the aggregates and the language are sent.
 */
export function createGeminiInsights(opts: {
  apiKey: string;
  model: string;
  fetchFn?: typeof fetch;
  logger?: Pick<Logger, 'error'>;
}): InsightsAi {
  const fetchFn = opts.fetchFn ?? fetch;
  const url = `${BASE}/${opts.model}:generateContent`;
  return {
    mode: 'gemini',
    model: opts.model,
    async generate(input: InsightInput, signal?: AbortSignal) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), INSIGHTS_TIMEOUT_MS);
      const sig = signal ? AbortSignal.any([signal, ctrl.signal]) : ctrl.signal;
      let res: Response;
      try {
        res = await fetchFn(url, {
          method: 'POST',
          headers: { 'x-goog-api-key': opts.apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: INSIGHTS_SYSTEM_PROMPT }] },
            contents: [{ role: 'user', parts: [{ text: JSON.stringify(input) }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              responseJsonSchema: JSON_SCHEMA,
              maxOutputTokens: 1024,
              thinkingConfig: { thinkingLevel: 'minimal' },
            },
          }),
          signal: sig,
        });
      } catch {
        throw new InsightsAiError('failed', ctrl.signal.aborted ? 'timeout' : 'network error');
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) {
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          opts.logger?.error(
            { status: res.status },
            'Gemini insights unavailable: check the key and model',
          );
          throw new InsightsAiError('unavailable', `http ${res.status}`);
        }
        throw new InsightsAiError('failed', `http ${res.status}`);
      }
      let body: GeminiResponse;
      try {
        body = (await res.json()) as GeminiResponse;
      } catch {
        throw new InsightsAiError('failed', 'unreadable response');
      }
      const cand = body.candidates?.[0];
      if (!cand || (cand.finishReason && cand.finishReason !== 'STOP')) {
        throw new InsightsAiError('failed', `finish ${cand?.finishReason ?? 'none'}`);
      }
      const text = (cand.content?.parts ?? []).map((p) => p.text ?? '').join('');
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new InsightsAiError('failed', 'malformed json');
      }
      return {
        raw,
        usage: {
          in: body.usageMetadata?.promptTokenCount ?? 0,
          out: body.usageMetadata?.candidatesTokenCount ?? 0,
        },
      };
    },
  };
}
