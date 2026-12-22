import {
  INSIGHT_AREAS,
  INSIGHT_ITEMS_MAX,
  INSIGHT_TEXT_MAX,
  type InsightArea,
  type InsightLang,
} from '../../contract';
import type { Adherence } from './adherence';

/** The numbers an insight may use. Aggregates only: no name, id, date of birth, gender, email or phone. */
export interface ProgressFacts {
  attendance: { visits30: number; visitsPrev30: number; streak: number };
  diet: Adherence;
  goals: { kcal: number; proteinG: number };
  body: { weeksTracked: number; weightChangeKg: number | null; latestWeightKg: number | null };
}

export interface InsightInput extends ProgressFacts {
  lang: InsightLang;
}

/** What is sent to the model: the aggregates and the language, nothing that identifies the member. */
export function buildInsightInput(facts: ProgressFacts, lang: InsightLang): InsightInput {
  return {
    lang,
    attendance: { ...facts.attendance },
    diet: { ...facts.diet },
    goals: { kcal: facts.goals.kcal, proteinG: facts.goals.proteinG },
    body: { ...facts.body },
  };
}

const URL_RE = /(https?:\/\/|www\.)\S+|\b[\w.-]+\.(com|in|org|net|io|co)\b/i;
const EMAIL_RE = /\S+@\S+/;
const PHONE_RE = /(\+?\d[\d\s-]{6,}\d)/;

function cleanText(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\s+/g, ' ').trim();
  if (!t || URL_RE.test(t) || EMAIL_RE.test(t) || PHONE_RE.test(t)) return null;
  return t.length > INSIGHT_TEXT_MAX ? `${t.slice(0, INSIGHT_TEXT_MAX - 1).trimEnd()}…` : t;
}

/**
 * Keeps at most three short items with a known area, and a next step. Drops any text with a link,
 * an email or a phone-like number. Null when nothing usable is left.
 */
export function sanitizeInsights(
  raw: unknown,
): { items: { area: InsightArea; text: string }[]; nextStep: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { items?: unknown; nextStep?: unknown };
  const items: { area: InsightArea; text: string }[] = [];
  for (const it of Array.isArray(r.items) ? r.items : []) {
    if (items.length >= INSIGHT_ITEMS_MAX) break;
    const o = (it ?? {}) as { area?: unknown; text?: unknown };
    const area = (INSIGHT_AREAS as readonly unknown[]).includes(o.area)
      ? (o.area as InsightArea)
      : 'general';
    const text = cleanText(o.text);
    if (text) items.push({ area, text });
  }
  const nextStep = cleanText(r.nextStep);
  if (items.length === 0 || !nextStep) return null;
  return { items, nextStep };
}
