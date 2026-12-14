import type { ClientSession } from 'mongoose';
import { isValidObjectId, type Types } from 'mongoose';
import type { MediaKind } from '../../contract';
import { HttpError } from '../../lib/http-error';
import { Media } from '../../models/media';

/** Claims a pending upload for its owner (pending -> attached). 404 if not theirs or wrong kind, 409 if already used. */
export async function claimMedia(
  mediaId: string,
  ownerId: string,
  kind: MediaKind,
  session: ClientSession,
) {
  const notFound = () => new HttpError(404, 'Photo not found', 'media_not_found');
  if (!isValidObjectId(mediaId)) throw notFound();
  const claimed = await Media.findOneAndUpdate(
    { _id: mediaId, ownerId, kind, status: 'pending' },
    { status: 'attached' },
    { session, returnDocument: 'after' },
  );
  if (claimed) return claimed;
  const existing = await Media.findOne({ _id: mediaId, ownerId, kind }, { status: 1 }, { session });
  if (existing?.status === 'attached') {
    throw new HttpError(409, 'This photo is already used', 'media_already_used');
  }
  throw notFound();
}

/** Embedded snapshot a post, story or event carries. */
export function embedMedia(m: {
  _id: Types.ObjectId;
  width: number;
  height: number;
  blurhash: string;
  variants?: { full?: unknown; medium?: unknown; thumb?: unknown } | null;
}) {
  const v = (x: unknown) => {
    const { key, width, height } = x as { key: string; width: number; height: number };
    return { key, width, height };
  };
  return {
    mediaId: m._id,
    width: m.width,
    height: m.height,
    blurhash: m.blurhash,
    variants: {
      full: v(m.variants!.full),
      medium: v(m.variants!.medium),
      thumb: v(m.variants!.thumb),
    },
  };
}
