import type { Types } from 'mongoose';
import { runSystem } from '../../lib/gym-context';
import { Media } from '../../models/media';

/** The 512 px profile photo URL for a user's avatar media, or null (initials). Only the URL leaves the API. */
export async function avatarUrlFor(
  mediaId: Types.ObjectId | string | null | undefined,
  base: string,
): Promise<string | null> {
  if (!mediaId) return null;
  // A user's own photo by id: read in any scope (sign-in has none yet; the owner may be in All gyms).
  const m = await runSystem(() =>
    Media.findById(mediaId, { 'variants.full.key': 1 }).lean().exec(),
  );
  return m?.variants?.full?.key ? `${base}/${m.variants.full.key}` : null;
}
