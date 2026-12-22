import { describe, expect, it } from 'vitest';
import { BADGE_IDS } from '../../contract';
import { adherence, longestDayRun } from './adherence';
import { earnedBadges, type BadgeFacts } from './badges';
import { buildInsightInput, sanitizeInsights, type ProgressFacts } from './insights';
import {
  distinctWeeks,
  measurementDateAllowed,
  measurementInRange,
  weightChange,
} from './measurements';

const none: BadgeFacts = {
  checkInsTotal: 0,
  bestStreak: 0,
  earlyCheckIns: 0,
  longestMealRunDays: 0,
  proteinGoalDays30: 0,
  measurementWeeks: 0,
  weightDropKg: null,
};

describe('earnedBadges (ANA-20): both sides of every threshold', () => {
  const cases: [string, Partial<BadgeFacts>, Partial<BadgeFacts>][] = [
    ['first_visit', { checkInsTotal: 0 }, { checkInsTotal: 1 }],
    ['visits_10', { checkInsTotal: 9 }, { checkInsTotal: 10 }],
    ['visits_50', { checkInsTotal: 49 }, { checkInsTotal: 50 }],
    ['hundred', { checkInsTotal: 99 }, { checkInsTotal: 100 }],
    ['streak21', { bestStreak: 20 }, { bestStreak: 21 }],
    ['early', { earlyCheckIns: 9 }, { earlyCheckIns: 10 }],
    ['diet_week', { longestMealRunDays: 6 }, { longestMealRunDays: 7 }],
    ['protein', { proteinGoalDays30: 6 }, { proteinGoalDays30: 7 }],
    ['tracker_4w', { measurementWeeks: 3 }, { measurementWeeks: 4 }],
    ['down_2kg', { weightDropKg: 1.9 }, { weightDropKg: 2.0 }],
  ];
  it.each(cases)('%s', (id, below, at) => {
    expect(earnedBadges({ ...none, ...below })).not.toContain(id);
    expect(earnedBadges({ ...none, ...at })).toContain(id);
  });
  it('covers all ten badges, in catalog order, and nothing for a new member', () => {
    expect(cases.map((c) => c[0])).toEqual([...BADGE_IDS]);
    expect(earnedBadges(none)).toEqual([]);
    expect(earnedBadges({ ...none, checkInsTotal: 120, weightDropKg: 3.3 })).toEqual([
      'first_visit',
      'visits_10',
      'visits_50',
      'hundred',
      'down_2kg',
    ]);
  });
  it('counts a float drop of 82.4 to 80.4 as 2 kg, and a gain as no drop', () => {
    expect(earnedBadges({ ...none, weightDropKg: 82.4 - 80.4 })).toContain('down_2kg');
    expect(earnedBadges({ ...none, weightDropKg: -2.5 })).not.toContain('down_2kg');
  });
});

describe('adherence (ANA-18)', () => {
  const goal = { kcal: 2000, proteinG: 100 };
  const today = '2026-12-18';
  it('counts the last 7 and 30 days, today included, with the 10 % calorie band', () => {
    const days = [
      { date: '2026-12-18', kcal: 2200, proteinG: 100 }, // on goal (edge), protein met
      { date: '2026-12-17', kcal: 2201, proteinG: 99 }, // off goal, protein short
      { date: '2026-12-12', kcal: 1800, proteinG: 120 }, // 7th day back: on goal
      { date: '2026-12-11', kcal: 2000, proteinG: 120 }, // 8 days back: 30-day only
      { date: '2026-11-19', kcal: 2000, proteinG: 120 }, // 30th day back
      { date: '2026-11-18', kcal: 2000, proteinG: 120 }, // 31 days back: out
      { date: '2026-12-19', kcal: 2000, proteinG: 120 }, // tomorrow: out
    ];
    expect(adherence(days, goal, today)).toEqual({
      logged7: 3,
      logged30: 5,
      onGoal7: 2,
      proteinDays30: 4,
    });
  });
  it('gives zeros with no meals', () => {
    expect(adherence([], goal, today)).toEqual({
      logged7: 0,
      logged30: 0,
      onGoal7: 0,
      proteinDays30: 0,
    });
  });
  it('finds the longest run of consecutive days across a month end', () => {
    expect(longestDayRun([])).toBe(0);
    expect(
      longestDayRun(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-03', '2026-12-01']),
    ).toBe(3);
  });
});

describe('measurements (ANA-17)', () => {
  it('checks the bounds and steps', () => {
    expect(measurementInRange({ weightKg: 79.1 })).toBe(true);
    expect(measurementInRange({ weightKg: 20 })).toBe(true);
    expect(measurementInRange({ weightKg: 19.9 })).toBe(false);
    expect(measurementInRange({ weightKg: 300.1 })).toBe(false);
    expect(measurementInRange({ weightKg: 79.15 })).toBe(false);
    expect(measurementInRange({ weightKg: 80, bodyFatPct: 22.1, waistCm: 88.5 })).toBe(true);
    expect(measurementInRange({ weightKg: 80, waistCm: 88.3 })).toBe(false);
    expect(measurementInRange({ weightKg: 80, bodyFatPct: 2.9 })).toBe(false);
    expect(measurementInRange({ weightKg: 80, bodyFatPct: null, waistCm: null })).toBe(true);
  });
  it('allows today and 30 days back, never the future', () => {
    expect(measurementDateAllowed('2026-12-18', '2026-12-18')).toBe(true);
    expect(measurementDateAllowed('2026-11-18', '2026-12-18')).toBe(true);
    expect(measurementDateAllowed('2026-11-17', '2026-12-18')).toBe(false);
    expect(measurementDateAllowed('2026-12-19', '2026-12-18')).toBe(false);
  });
  it('gives the change to 0.1 kg and counts Monday-based weeks', () => {
    expect(weightChange([{ weightKg: 82.4 }])).toBeNull();
    expect(weightChange([{ weightKg: 82.4 }, { weightKg: 80.0 }, { weightKg: 79.1 }])).toBe(-3.3);
    expect(distinctWeeks(['2026-12-14', '2026-12-20', '2026-12-21', '2026-12-07'])).toBe(3);
  });
});

describe('insights (ANA-19)', () => {
  const facts: ProgressFacts = {
    attendance: { visits30: 16, visitsPrev30: 12, streak: 18 },
    diet: { logged7: 5, logged30: 20, onGoal7: 3, proteinDays30: 8 },
    goals: { kcal: 2000, proteinG: 100 },
    body: { weeksTracked: 12, weightChangeKg: -3.3, latestWeightKg: 79.1 },
  };
  it('sends aggregates and the language only', () => {
    const input = buildInsightInput(facts, 'hi');
    expect(input.lang).toBe('hi');
    expect(JSON.stringify(input)).not.toMatch(/name|email|phone|dateOfBirth|gender|memberId|"id"/);
  });
  it('keeps three short items and a next step, defaulting an unknown area', () => {
    const out = sanitizeInsights({
      items: [
        { area: 'attendance', text: '  You came in 16 times.  ' },
        { area: 'mood', text: 'Keep it steady.' },
        { area: 'diet', text: 'x'.repeat(250) },
        { area: 'body', text: 'A fourth item is dropped.' },
      ],
      nextStep: 'Log meals on 6 of the next 7 days.',
    });
    expect(out!.items).toHaveLength(3);
    expect(out!.items[0]).toEqual({ area: 'attendance', text: 'You came in 16 times.' });
    expect(out!.items[1]!.area).toBe('general');
    expect(out!.items[2]!.text.length).toBe(200);
  });
  it('drops links, emails and phone numbers, and gives null when nothing is left', () => {
    const out = sanitizeInsights({
      items: [
        { area: 'diet', text: 'See https://example.com for recipes' },
        { area: 'diet', text: 'Write to coach@example.com' },
        { area: 'diet', text: 'Call +91 90000 12345 today' },
        { area: 'body', text: 'Down 3.3 kg in 12 weeks.' },
      ],
      nextStep: 'Visit www.example.in',
    });
    expect(out).toBeNull();
    expect(
      sanitizeInsights({
        items: [{ area: 'body', text: 'Down 3.3 kg in 12 weeks.' }],
        nextStep: 'Weigh in on Mondays.',
      })!.items,
    ).toEqual([{ area: 'body', text: 'Down 3.3 kg in 12 weeks.' }]);
    expect(sanitizeInsights(null)).toBeNull();
    expect(sanitizeInsights({ items: 'x', nextStep: 'y' })).toBeNull();
  });
});
