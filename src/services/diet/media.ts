import type { Types } from 'mongoose';
import { Media } from '../../models/media';
import type { MediaStore } from '../media/store';

interface MediaRow {
  _id: Types.ObjectId;
  variants?: Record<string, { key: string } | null | undefined> | null;
}

/**
 * Removes meal photos at once: marks them deleted first (so the sweep finishes the job if a file
 * cannot be removed now), deletes the files, then the rows. A failure never blocks the member.
 */
export async function dropMediaFiles(
  rows: readonly MediaRow[],
  store: MediaStore,
  logger: { warn: (o: object, m: string) => void },
): Promise<void> {
  if (rows.length === 0) return;
  await Media.updateMany({ _id: { $in: rows.map((r) => r._id) } }, { status: 'deleted' });
  for (const m of rows) {
    try {
      const keys = new Set(Object.values(m.variants ?? {}).flatMap((v) => (v ? [v.key] : [])));
      for (const key of keys) await store.delete(key);
      await Media.deleteOne({ _id: m._id });
    } catch (err) {
      logger.warn({ err }, 'could not remove a meal photo; the sweep will');
    }
  }
}

export async function dropMediaById(
  id: Types.ObjectId | string | null | undefined,
  store: MediaStore,
  logger: { warn: (o: object, m: string) => void },
): Promise<void> {
  if (!id) return;
  const row = await Media.findById(id).lean();
  if (row) await dropMediaFiles([row], store, logger);
}
