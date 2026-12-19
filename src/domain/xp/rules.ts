import type { XpRule, XpSource } from '../../contract';

/** XP per source (rules version 1). Challenge is listed but not earnable until a challenges API exists. */
export const XP_PER: Record<XpSource, number> = {
  check_in: 20,
  streak_day: 5,
  meal: 5,
  measurement: 10,
  badge: 50,
  challenge: 100,
};
export const MEALS_PER_DAY_MAX = 3;
export const MEASUREMENTS_PER_WEEK_MAX = 1;
/** Events this many days back (and newer) are rebuilt on every refresh; older ones are frozen. */
export const XP_REBUILD_DAYS = 35;

export function xpRules(): XpRule[] {
  const rule = (id: XpSource, over: Partial<XpRule> = {}): XpRule => ({
    id,
    xp: XP_PER[id],
    perDay: null,
    perWeek: null,
    available: true,
    ...over,
  });
  return [
    rule('check_in'),
    rule('streak_day'),
    rule('meal', { perDay: MEALS_PER_DAY_MAX }),
    rule('measurement', { perWeek: MEASUREMENTS_PER_WEEK_MAX }),
    rule('badge'),
    rule('challenge', { available: false }),
  ];
}
