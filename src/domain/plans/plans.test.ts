import { describe, expect, it } from 'vitest';
import {
  PLAN_DAYS,
  PLAN_FOODS,
  PLAN_GOALS,
  PLAN_LEVELS,
  PLAN_MEAL_SLOTS,
  PLAN_MODES,
  PLAN_SESSIONS,
  memberPlanSchema,
  type PlanInput,
} from '../../contract';
import { DAY, PLAN_TEMPLATES_VERSION, SESSIONS, buildPlan } from './templates';

// The web app's preview tables, written out again here so a typo in the moved copy is caught.
const EXPECTED_SPLITS = {
  gym: {
    build_muscle: ['push', 'pull', 'legs', 'full', 'cardio'],
    lose_fat: ['full', 'cardio', 'legs', 'push', 'cardio'],
    get_fitter: ['full', 'cardio', 'legs', 'cardio', 'pull'],
    stay_active: ['full', 'cardio', 'full', 'cardio', 'legs'],
  },
  pilates: {
    build_muscle: ['pilatesCore', 'pilatesLegs', 'pilatesFlow', 'pilatesCore', 'pilatesMobility'],
    lose_fat: ['pilatesFlow', 'pilatesCore', 'pilatesLegs', 'pilatesFlow', 'pilatesMobility'],
    get_fitter: ['pilatesCore', 'pilatesFlow', 'pilatesLegs', 'pilatesMobility', 'pilatesFlow'],
    stay_active: [
      'pilatesMobility',
      'pilatesCore',
      'pilatesMobility',
      'pilatesFlow',
      'pilatesMobility',
    ],
  },
} as const;
const WEEKDAY_PREFIX = [0, 1, 3, 5, 6]; // Mon, Tue, Thu, Sat, Sun
const EXPECTED_KCAL = { lose_fat: 1700, build_muscle: 2400, get_fitter: 2000, stay_active: 2000 };

const input = (over: Partial<PlanInput> = {}): PlanInput => ({
  goal: 'build_muscle',
  days: 4,
  level: 'beginner',
  mode: 'gym',
  food: 'veg',
  ...over,
});

describe('buildPlan (RB-10)', () => {
  for (const mode of PLAN_MODES) {
    for (const goal of PLAN_GOALS) {
      for (const days of PLAN_DAYS) {
        it(`${mode} / ${goal} / ${days} days gives ${days} sessions on the first ${days} of Mon, Tue, Thu, Sat, Sun`, () => {
          const plan = buildPlan(input({ mode, goal, days }), { adult: true });
          expect(plan.workout.map((d) => d.weekday)).toEqual(WEEKDAY_PREFIX.slice(0, days));
          expect(plan.workout.map((d) => d.session)).toEqual(
            EXPECTED_SPLITS[mode][goal].slice(0, days),
          );
          for (const day of plan.workout) {
            expect(day.exercises.length).toBeGreaterThanOrEqual(3);
            expect(day.exercises).toEqual(SESSIONS[day.session]);
          }
        });
      }
    }
  }

  it('every session key in the tables is a known session, and every exercise has an amount', () => {
    expect(Object.keys(SESSIONS).sort()).toEqual([...PLAN_SESSIONS].sort());
    for (const exercises of Object.values(SESSIONS)) {
      for (const e of exercises) expect(e.amount).toMatch(/^(\d+×\d+( s)?|\d+ min)$/);
    }
  });

  it('each food gives the 5-meal day in slot order', () => {
    for (const food of PLAN_FOODS) {
      const { diet } = buildPlan(input({ food }), { adult: true });
      expect(diet.meals.map((m) => m.slot)).toEqual([...PLAN_MEAL_SLOTS]);
      expect(diet.meals).toEqual(DAY[food]);
    }
    const names = (food: 'veg' | 'egg' | 'nonveg') =>
      buildPlan(input({ food }), { adult: true }).diet.meals.map((m) => m.key);
    expect(names('veg')).toEqual([
      'vegBreakfast',
      'fruitNuts',
      'vegLunch',
      'vegEvening',
      'vegDinner',
    ]);
    expect(names('egg')).toEqual([
      'eggBreakfast',
      'fruitNuts',
      'eggLunch',
      'eggEvening',
      'eggDinner',
    ]);
    expect(names('nonveg')).toEqual([
      'eggBreakfast',
      'fruitNuts',
      'nonvegLunch',
      'vegEvening',
      'nonvegDinner',
    ]);
  });

  it('the level is carried but does not change the templates yet (open question 97)', () => {
    const a = buildPlan(input({ level: 'beginner' }), { adult: true });
    const b = buildPlan(input({ level: 'intermediate' }), { adult: true });
    expect(a.workout).toEqual(b.workout);
    expect(a.diet).toEqual(b.diet);
    expect(b.input.level).toBe('intermediate');
    expect(PLAN_LEVELS).toEqual(['beginner', 'intermediate']);
  });

  it('returns copies, so a caller cannot change the tables', () => {
    const plan = buildPlan(input(), { adult: true });
    plan.workout[0]!.exercises[0]!.amount = 'changed';
    plan.diet.meals[0]!.kcal = 1;
    expect(buildPlan(input(), { adult: true }).workout[0]!.exercises[0]!.amount).toBe('3×10');
    expect(DAY.veg[0]!.kcal).toBe(380);
  });

  it('fits the contract once it has a version and a time', () => {
    const plan = buildPlan(input(), { adult: true });
    const parsed = memberPlanSchema.safeParse({
      ...plan,
      templatesVersion: PLAN_TEMPLATES_VERSION,
      updatedAt: '2026-12-18T04:30:00.000Z',
    });
    expect(parsed.success).toBe(true);
  });
});

describe('goal calories (RB-12)', () => {
  it('gives an adult 1700 / 2400 / 2000 / 2000', () => {
    for (const goal of PLAN_GOALS) {
      expect(buildPlan(input({ goal }), { adult: true }).diet.goalKcal).toBe(EXPECTED_KCAL[goal]);
    }
  });

  it('gives a minor, or a member with no date of birth, no figure', () => {
    for (const goal of PLAN_GOALS) {
      expect(buildPlan(input({ goal }), { adult: false }).diet.goalKcal).toBeNull();
    }
  });
});
