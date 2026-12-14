import { ORPHAN_MEDIA_HOURS } from '../../domain/feed/constants';
import { Media } from '../../models/media';
import type { MediaStore } from '../../services/media/store';

export interface MediaSweepResult {
  orphans: number;
  removed: number;
  expiredStories: number;
  /** Diet meal photos past their 30 days. The meal entry stays and shows no photo. */
  expiredMeals: number;
  /** Files that are due but kept for an open report or the evidence retention period. */
  held: number;
}

/**
 * Deletes files and rows for: uploads never attached to a post or story (older than 24 h),
 * media of removed posts and stories, story media whose 24 hours are over, and Diet meal photos older than 30 days. Idempotent.
 * Media under an open report (evidence hold) or inside its retention period (retainUntil) stays.
 */
export async function runMediaSweep(
  now: Date,
  deps: { store: MediaStore },
): Promise<MediaSweepResult> {
  const cutoff = new Date(now.getTime() - ORPHAN_MEDIA_HOURS * 3_600_000);
  const result: MediaSweepResult = {
    orphans: 0,
    removed: 0,
    expiredStories: 0,
    expiredMeals: 0,
    held: 0,
  };
  const groups: [Exclude<keyof MediaSweepResult, 'held'>, Record<string, unknown>][] = [
    ['orphans', { status: 'pending', createdAt: { $lt: cutoff } }],
    ['removed', { status: 'deleted' }],
    ['expiredStories', { kind: 'story', status: 'attached', expiresAt: { $lte: now } }],
    ['expiredMeals', { kind: 'meal', status: 'attached', expiresAt: { $lte: now } }],
  ];
  const kept = { $or: [{ evidenceHold: true }, { retainUntil: { $gt: now } }] };
  const free = {
    evidenceHold: { $ne: true },
    $or: [{ retainUntil: null }, { retainUntil: { $lte: now } }],
  };
  for (const [name, due] of groups) {
    result.held += await Media.countDocuments({ ...due, ...kept });
    const filter = { ...due, ...free };
    for (;;) {
      const batch = await Media.find(filter).limit(100).lean();
      if (batch.length === 0) break;
      for (const m of batch) {
        const keys = new Set(
          [m.variants?.full, m.variants?.medium, m.variants?.thumb].flatMap((v) =>
            v ? [v.key] : [],
          ),
        );
        for (const key of keys) await deps.store.delete(key);
        await Media.deleteOne({ _id: m._id });
        result[name]++;
      }
    }
  }
  return result;
}
