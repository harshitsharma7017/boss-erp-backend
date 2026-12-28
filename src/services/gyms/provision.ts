import { DEFAULT_SHIFT_SEGMENTS, SHIFT_CODES, SHIFT_NAMES } from '../../contract';
import { DEFAULT_SETTINGS } from '../../domain/settings';
import { runInGym } from '../../lib/gym-context';
import { Channel } from '../../models/channel';
import { CoverRule } from '../../models/cover-rule';
import { Settings } from '../../models/settings';
import { ShiftType } from '../../models/shift-type';

/** The Community channels every gym starts with (the same four the seed has). */
export const DEFAULT_CHANNELS = [
  { slug: 'general', name: 'General' },
  { slug: 'transformations', name: 'Transformations' },
  { slug: 'nutrition', name: 'Nutrition' },
  { slug: 'challenges', name: 'Challenges' },
] as const;

/**
 * Gives a new gym what the app expects to find (docs/multi-gym-plan.md, "Per-gym singletons"): roster
 * settings and cover rules at their defaults, the built-in shift types and the Community channels.
 * Club, business and call settings already fall back to defaults when absent. Safe to run again:
 * it only adds what is missing.
 */
export async function provisionGym(gymId: string): Promise<void> {
  await runInGym(gymId, async () => {
    if (!(await Settings.exists({ key: 'default' }).exec())) {
      await Settings.create({
        key: 'default',
        blocks: DEFAULT_SETTINGS.blocks,
        graceMinutes: DEFAULT_SETTINGS.graceMinutes,
        weekStartsOn: DEFAULT_SETTINGS.weekStartsOn,
        timezone: DEFAULT_SETTINGS.timezone,
      });
    }
    for (const block of ['MORNING', 'EVENING'] as const) {
      for (const dayType of ['WEEKDAY', 'SUNDAY'] as const) {
        if (await CoverRule.exists({ block, dayType }).exec()) continue;
        await CoverRule.create({
          block,
          dayType,
          requiredCount: DEFAULT_SETTINGS.coverRequired[dayType],
        });
      }
    }
    for (const code of SHIFT_CODES) {
      if (await ShiftType.exists({ code }).exec()) continue;
      await ShiftType.create({
        code,
        name: SHIFT_NAMES[code],
        segments: DEFAULT_SHIFT_SEGMENTS[code],
        active: true,
      });
    }
    for (const [i, c] of DEFAULT_CHANNELS.entries()) {
      if (await Channel.exists({ slug: c.slug }).exec()) continue;
      await Channel.create({ ...c, order: i + 1, active: true });
    }
  });
}
