import type {
  MemberPlan,
  PlanFood,
  PlanGoal,
  PlanInput,
  PlanMealSlot,
  PlanMode,
  PlanSession,
} from '../../contract';

/**
 * The sample workout and diet tables, moved word for word from the web app's preview. A plan is a
 * lookup: the goal and mode pick the weekly split, the food picks the sample day. Nothing is
 * calculated, no AI is called. Bump this number when a table changes; stored plans keep only the
 * member's answers, so they read the new tables on the next fetch.
 */
export const PLAN_TEMPLATES_VERSION = 1;

type Exercise = { key: string; amount: string };
type Meal = { slot: PlanMealSlot; key: string; kcal: number; proteinG: number };

const ex = (key: string, amount: string): Exercise => ({ key, amount });

export const SESSIONS: Record<PlanSession, Exercise[]> = {
  push: [
    ex('benchPress', '3×10'),
    ex('shoulderPress', '3×10'),
    ex('inclineDumbbellPress', '3×12'),
    ex('tricepsPushdown', '3×12'),
  ],
  pull: [
    ex('latPulldown', '3×10'),
    ex('seatedRow', '3×10'),
    ex('facePull', '3×15'),
    ex('bicepsCurl', '3×12'),
  ],
  legs: [
    ex('squat', '3×10'),
    ex('legPress', '3×12'),
    ex('romanianDeadlift', '3×10'),
    ex('calfRaise', '3×15'),
  ],
  full: [
    ex('gobletSquat', '3×12'),
    ex('pushUp', '3×10'),
    ex('dumbbellRow', '3×10'),
    ex('plank', '3×30 s'),
  ],
  cardio: [ex('treadmillIntervals', '20 min'), ex('rowing', '10 min'), ex('stretching', '10 min')],
  pilatesCore: [
    ex('hundred', '1 min'),
    ex('rollUp', '2×8'),
    ex('singleLegStretch', '2×10'),
    ex('plank', '3×30 s'),
  ],
  pilatesLegs: [
    ex('glutesBridge', '2×12'),
    ex('sideLegLift', '2×12'),
    ex('clamshell', '2×15'),
    ex('wallSit', '3×30 s'),
  ],
  pilatesFlow: [
    ex('catCow', '2×10'),
    ex('swan', '2×8'),
    ex('teaser', '2×6'),
    ex('sidePlank', '2×20 s'),
  ],
  pilatesMobility: [ex('catCow', '2×10'), ex('spineStretch', '2×8'), ex('childsPose', '1 min')],
};

/** A week has five training slots (Mon, Tue, Thu, Sat, Sun); "N days a week" keeps the first N. */
export const WEEKDAYS = [0, 1, 3, 5, 6] as const;

export const SPLITS: Record<PlanMode, Record<PlanGoal, PlanSession[]>> = {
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
};

/** Approximate daily goal, a label only. Shown to adults only. */
export const GOAL_KCAL: Record<PlanGoal, number> = {
  lose_fat: 1700,
  build_muscle: 2400,
  get_fitter: 2000,
  stay_active: 2000,
};

const meal = (slot: PlanMealSlot, key: string, kcal: number, proteinG: number): Meal => ({
  slot,
  key,
  kcal,
  proteinG,
});

export const DAY: Record<PlanFood, Meal[]> = {
  veg: [
    meal('breakfast', 'vegBreakfast', 380, 14),
    meal('snack', 'fruitNuts', 190, 5),
    meal('lunch', 'vegLunch', 620, 28),
    meal('evening', 'vegEvening', 180, 11),
    meal('dinner', 'vegDinner', 560, 20),
  ],
  egg: [
    meal('breakfast', 'eggBreakfast', 400, 22),
    meal('snack', 'fruitNuts', 190, 5),
    meal('lunch', 'eggLunch', 640, 30),
    meal('evening', 'eggEvening', 160, 13),
    meal('dinner', 'eggDinner', 520, 25),
  ],
  nonveg: [
    meal('breakfast', 'eggBreakfast', 400, 22),
    meal('snack', 'fruitNuts', 190, 5),
    meal('lunch', 'nonvegLunch', 680, 38),
    meal('evening', 'vegEvening', 180, 11),
    meal('dinner', 'nonvegDinner', 580, 40),
  ],
};

/**
 * The plan for a set of answers. Pure. `adult` is 18 or over by the staff-entered date of birth;
 * for a minor, or a member with no date of birth, there is no calorie target (`goalKcal: null`).
 */
export function buildPlan(
  input: PlanInput,
  opts: { adult: boolean },
): Pick<MemberPlan, 'input' | 'workout' | 'diet'> {
  const split = SPLITS[input.mode][input.goal].slice(0, input.days);
  return {
    input,
    workout: split.map((session, i) => ({
      weekday: WEEKDAYS[i]!,
      session,
      exercises: SESSIONS[session].map((e) => ({ ...e })),
    })),
    diet: {
      goalKcal: opts.adult ? GOAL_KCAL[input.goal] : null,
      meals: DAY[input.food].map((m) => ({ ...m })),
    },
  };
}
