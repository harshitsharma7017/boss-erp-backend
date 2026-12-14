import { describe, expect, it } from 'vitest';
import { DEFAULT_NUTRITION_GOALS } from '../../contract';
import { dayViewable, mealDateAllowed, quotaResetsAt, usageDay } from './dates';
import { sanitizeEstimate, type RawEstimate } from './estimate';
import { macroKcal, remaining, resolveGoals } from './goals';
import { dayTotals, normaliseItem, nextSource, sameItems, sumItems, type DietItem } from './totals';
import { dietAiEligibility } from './eligibility';
import { todayIst } from '../roster-rules/week';

const item = (o: Partial<DietItem> = {}): DietItem => ({
  name: 'Roti',
  portion: '2 medium (~80 g)',
  grams: 80,
  kcal: 240,
  proteinG: 8,
  carbsG: 48,
  fatG: 3,
  confidence: 'high',
  fromLabel: false,
  ...o,
});

describe('totals', () => {
  it('sums first and rounds once', () => {
    const items = Array.from({ length: 3 }, () => ({
      kcal: 33.4,
      proteinG: 0.04,
      carbsG: 0.04,
      fatG: 0.04,
    }));
    // 3 x 33.4 = 100.2 -> 100 (rounding each item first would give 99); 3 x 0.04 = 0.12 -> 0.1
    expect(sumItems(items)).toEqual({ kcal: 100, proteinG: 0.1, carbsG: 0.1, fatG: 0.1 });
  });

  it('counts only logged meals', () => {
    const t = (kcal: number) => ({ kcal, proteinG: 1, carbsG: 2, fatG: 3 });
    expect(
      dayTotals([
        { status: 'logged', totals: t(300) },
        { status: 'draft', totals: t(900) },
        { status: 'logged', totals: t(200) },
      ]),
    ).toEqual({ kcal: 500, proteinG: 2, carbsG: 4, fatG: 6 });
    expect(dayTotals([])).toEqual({ kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 });
  });

  it('normalises an item: trims, rounds, grams 0 becomes null', () => {
    const n = normaliseItem(
      item({ name: '  Dal ', portion: ' 1 katori ', grams: 0, kcal: 180.4, proteinG: 9.04 }),
    );
    expect(n).toMatchObject({
      name: 'Dal',
      portion: '1 katori',
      grams: null,
      kcal: 180,
      proteinG: 9,
    });
  });
});

describe('source', () => {
  it('sameItems ignores whitespace and rounding but not values or order', () => {
    const a = [item(), item({ name: 'Dal', kcal: 180 })];
    expect(sameItems(a, [item({ name: ' Roti ' }), item({ name: 'Dal', kcal: 180.2 })])).toBe(true);
    expect(sameItems(a, [item(), item({ name: 'Dal', kcal: 190 })])).toBe(false);
    expect(sameItems(a, [a[1]!, a[0]!])).toBe(false);
    expect(sameItems(a, [a[0]!])).toBe(false);
  });

  it('ai stays ai when unchanged, becomes edited on any change, never goes back', () => {
    const stored = [item()];
    expect(nextSource('ai', stored, [item()])).toBe('ai');
    expect(nextSource('ai', stored, [item({ kcal: 250 })])).toBe('edited');
    expect(nextSource('ai', stored, [item(), item({ name: 'Curd' })])).toBe('edited');
    expect(nextSource('edited', stored, [item()])).toBe('edited');
    expect(nextSource('manual', stored, [item({ kcal: 1 })])).toBe('manual');
  });
});

describe('goals', () => {
  it('uses the defaults when nothing is stored', () => {
    expect(resolveGoals(null)).toEqual({
      ...DEFAULT_NUTRITION_GOALS,
      isDefault: true,
      macroKcal: 4 * 120 + 4 * 225 + 9 * 67,
    });
  });

  it('uses custom goals and computes macroKcal', () => {
    const g = resolveGoals({ kcal: 2600, proteinG: 160, carbsG: 300, fatG: 80 });
    expect(g.isDefault).toBe(false);
    expect(g.macroKcal).toBe(macroKcal({ proteinG: 160, carbsG: 300, fatG: 80 }));
    expect(g.macroKcal).toBe(2560);
  });

  it('remaining may be negative', () => {
    const goals = resolveGoals(null);
    const r = remaining({ kcal: 2300, proteinG: 130.5, carbsG: 100, fatG: 70 }, goals);
    expect(r).toEqual({ kcal: -300, proteinG: -10.5, carbsG: 125, fatG: -3 });
  });
});

describe('estimate sanitising', () => {
  const base = {
    name: 'Roti',
    portion: '2 medium',
    grams: 80,
    kcal: 240,
    proteinG: 8,
    carbsG: 48,
    fatG: 3,
    confidence: 'high' as const,
    fromLabel: false,
  };
  const raw = (o: Partial<RawEstimate> = {}): RawEstimate => ({
    verdict: 'food',
    items: [base],
    note: '',
    ...o,
  });

  it('keeps a good estimate and turns note "" and grams 0 into null', () => {
    const r = sanitizeEstimate(raw({ items: [{ ...base, grams: 0 }] }));
    expect(r.verdict).toBe('food');
    expect(r.note).toBeNull();
    expect(r.items[0]).toMatchObject({ name: 'Roti', grams: null, confidence: 'high' });
  });

  it('clamps values, trims names and caps the list at 15', () => {
    const big = { ...base, name: '  Huge  ', kcal: 99999, proteinG: 999, carbsG: -4 };
    const r = sanitizeEstimate(raw({ items: Array(20).fill(big) }));
    expect(r.items).toHaveLength(15);
    expect(r.items[0]).toMatchObject({ name: 'Huge', kcal: 3000, proteinG: 300, carbsG: 0 });
  });

  it('drops empty names and all-zero items', () => {
    const r = sanitizeEstimate(
      raw({
        items: [
          { ...base, name: '   ' },
          { ...base, kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 },
          base,
        ],
      }),
    );
    expect(r.items).toHaveLength(1);
  });

  it('downgrades confidence when kcal and macros disagree, leaving the numbers alone', () => {
    const r = sanitizeEstimate(raw({ items: [{ ...base, kcal: 900 }] }));
    expect(r.items[0]).toMatchObject({ kcal: 900, proteinG: 8, confidence: 'low' });
    // Within tolerance: 4*8+4*48+9*3 = 251 vs 240.
    expect(sanitizeEstimate(raw()).items[0]!.confidence).toBe('high');
  });

  it('food with no usable item becomes unreadable; other verdicts return no items', () => {
    expect(sanitizeEstimate(raw({ items: [] })).verdict).toBe('unreadable');
    const nf = sanitizeEstimate(raw({ verdict: 'not_food', note: ' A selfie. ' }));
    expect(nf).toEqual({ verdict: 'not_food', items: [], note: 'A selfie.' });
  });
});

describe('IST dates', () => {
  it('flips the day at 18:30 UTC', () => {
    expect(todayIst(new Date('2026-12-14T18:29:00Z'))).toBe('2026-12-14');
    expect(todayIst(new Date('2026-12-14T18:31:00Z'))).toBe('2026-12-15');
    expect(usageDay(new Date('2026-12-14T18:29:00Z'))).toBe('2026-12-14');
    expect(usageDay(new Date('2026-12-14T18:31:00Z'))).toBe('2026-12-15');
  });

  it('allows today and the 6 days before it, never the future', () => {
    expect(mealDateAllowed('2026-12-14', '2026-12-14')).toBe(true);
    expect(mealDateAllowed('2026-12-08', '2026-12-14')).toBe(true);
    expect(mealDateAllowed('2026-12-07', '2026-12-14')).toBe(false);
    expect(mealDateAllowed('2026-12-15', '2026-12-14')).toBe(false);
    // 00:01 IST on 15 Dec: 8 Dec has just left the window.
    const today = todayIst(new Date('2026-12-14T18:31:00Z'));
    expect(mealDateAllowed('2026-12-08', today)).toBe(false);
    expect(mealDateAllowed('2026-12-09', today)).toBe(true);
  });

  it('lets any past day be viewed, not the future', () => {
    expect(dayViewable('2025-01-01', '2026-12-14')).toBe(true);
    expect(dayViewable('2026-12-14', '2026-12-14')).toBe(true);
    expect(dayViewable('2026-12-15', '2026-12-14')).toBe(false);
  });

  it('resets the quota at the next IST midnight', () => {
    expect(quotaResetsAt(new Date('2026-12-14T10:00:00Z')).toISOString()).toBe(
      '2026-12-14T18:30:00.000Z',
    );
    expect(quotaResetsAt(new Date('2026-12-14T18:31:00Z')).toISOString()).toBe(
      '2026-12-15T18:30:00.000Z',
    );
  });
});

describe('photo estimate eligibility', () => {
  it('needs a date of birth and 18 years', () => {
    const today = '2026-12-14';
    expect(dietAiEligibility({}, today)).toEqual({ ok: false, reason: 'age_unknown' });
    expect(dietAiEligibility({ dateOfBirth: new Date('2008-12-15') }, today)).toEqual({
      ok: false,
      reason: 'under_18',
    });
    expect(dietAiEligibility({ dateOfBirth: new Date('2008-12-14') }, today)).toEqual({ ok: true });
  });
});
