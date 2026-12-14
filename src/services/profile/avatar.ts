import type { Types } from 'mongoose';
import { Media } from '../../models/media';

/** The 512 px profile photo URL for a user's avatar media, or null (initials). Only the URL leaves the API. */
export async function avatarUrlFor(
  mediaId: Types.ObjectId | string | null | undefined,
  base: string,
): Promise<string | null> {
  if (!mediaId) return null;
  const m = await Media.findById(mediaId, { 'variants.full.key': 1 }).lean();
  return m?.variants?.full?.key ? `${base}/${m.variants.full.key}` : null;
}
