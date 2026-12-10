import type { CoverBlock, RequestImpact } from '../../contract';
import { computeWeek, type WeekEntry, type WeekFlag } from '../roster-rules';
import type { EntryChange } from './apply';

type WeekArgs = Parameters<typeof computeWeek>[0];

export interface ImpactInput extends WeekArgs {
  trainers: { id: string; firstName: string }[];
}

const flagKey = (f: WeekFlag) => JSON.stringify(f);

/** Applies changes to a week's entries (after = null removes the entry). */
export function applyToEntries(entries: WeekEntry[], changes: EntryChange[]): WeekEntry[] {
  const out = entries.filter(
    (e) => !changes.some((c) => c.trainerId === e.trainerId && c.date === e.date),
  );
  for (const c of changes) {
    if (c.after) {
      out.push({
        trainerId: c.trainerId,
        date: c.date,
        shiftCode: c.after.shiftCode,
        segments: c.after.segments,
      });
    }
  }
  return out;
}

/** Runs the roster rules before and after the changes. Serves both the preview and the approval. */
export function computeImpact(
  input: ImpactInput,
  changes: EntryChange[],
  date: string,
): RequestImpact {
  const affected = [...new Set(changes.map((c) => c.trainerId))];
  const trainerIds = [...new Set([...input.trainerIds, ...affected])];
  const base = { ...input, trainerIds };
  const before = computeWeek(base);
  const after = computeWeek({ ...base, entries: applyToEntries(input.entries, changes) });
  const nameOf = (id: string) => input.trainers.find((t) => t.id === id)?.firstName ?? '';

  const cell = (week: typeof before, block: CoverBlock) =>
    week.cover.find((c) => c.date === date && c.block === block)!;
  const blocks: CoverBlock[] = ['MORNING', 'EVENING'];
  const beforeKeys = new Set(before.flags.map(flagKey));
  const afterKeys = new Set(after.flags.map(flagKey));

  return {
    date,
    changes: changes.map((c) => ({ ...c, firstName: nameOf(c.trainerId) })),
    cover: blocks.map((block) => {
      const b = cell(before, block);
      const a = cell(after, block);
      return {
        block,
        required: b.required,
        onFloorBefore: b.onFloor,
        onFloorAfter: a.onFloor,
        shortBefore: b.short,
        shortAfter: a.short,
      };
    }),
    hours: affected.map((trainerId) => ({
      trainerId,
      firstName: nameOf(trainerId),
      before: before.trainers.find((t) => t.trainerId === trainerId)!.minutes,
      after: after.trainers.find((t) => t.trainerId === trainerId)!.minutes,
    })),
    flagsAdded: after.flags.filter((f) => !beforeKeys.has(flagKey(f))),
    flagsRemoved: before.flags.filter((f) => !afterKeys.has(flagKey(f))),
  };
}
