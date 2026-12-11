import { ORPHAN_MEDIA_HOURS } from '../../domain/feed/constants';
import { Media } from '../../models/media';
import type { MediaStore } from '../../services/media/store';

export interface MediaSweepResult {
  orphans: number;
  removed: number;
  expiredStories: number;
}

/**
 * Deletes files and rows for: uploads never attached to a post or story (older than 24 h),
 * media of removed posts and stories, and story media whose 24 hours are over. Idempotent.
 */
export async function runMediaSweep(
  now: Date,
  deps: { store: MediaStore },
): Promise<MediaSweepResult> {
  const cutoff = new Date(now.getTime() - ORPHAN_MEDIA_HOURS * 3_600_000);
  const result: MediaSweepResult = { orphans: 0, removed: 0, expiredStories: 0 };
  const groups: [keyof MediaSweepResult, Record<string, unknown>][] = [
    ['orphans', { status: 'pending', createdAt: { $lt: cutoff } }],
    ['removed', { status: 'deleted' }],
    ['expiredStories', { kind: 'story', status: 'attached', expiresAt: { $lte: now } }],
  ];
  for (const [name, filter] of groups) {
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
