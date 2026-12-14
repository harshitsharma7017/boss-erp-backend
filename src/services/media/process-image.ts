import { randomBytes } from 'node:crypto';
import { encode } from 'blurhash';
import sharp, { type Metadata } from 'sharp';
import type { MediaKind } from '../../contract';

export type ProcessKind = MediaKind | 'avatar' | 'meal';
import { HttpError } from '../../lib/http-error';
import {
  ASPECT,
  AVATAR_MIN_SHORT_SIDE,
  AVATAR_SIZE,
  BLURHASH_SAMPLE,
  FULL_MAX_BYTES,
  MAX_INPUT_PIXELS,
  MEDIUM_QUALITY,
  MIN_SHORT_SIDE,
  THUMB_QUALITY,
  VARIANTS,
  blurhashComponents,
  clampAspect,
  fitInside,
  pickQuality,
} from '../../domain/media/policy';
import { sniffImage } from '../../domain/media/sniff';
import type { MediaStore } from './store';

sharp.concurrency(2);

export interface StoredVariant {
  key: string;
  width: number;
  height: number;
  bytes: number;
}
export interface ProcessedImage {
  width: number;
  height: number;
  blurhash: string;
  variants: { full: StoredVariant; medium: StoredVariant; thumb: StoredVariant };
}

const unsupported = (reason: string) =>
  new HttpError(415, 'Only photos (JPEG, PNG or WebP) can be uploaded', 'unsupported_image', {
    reason,
  });

function newKey(kind: ProcessKind, now: Date): string {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${kind}/${yyyy}/${mm}/${randomBytes(16).toString('base64url')}`;
}

/**
 * Validates by content (never by file name or MIME header), re-encodes to WebP and stores three variants.
 * No metadata is carried over: EXIF, GPS, XMP, IPTC and ICC are all dropped, orientation is applied first.
 */
export async function processImage(
  input: Buffer,
  kind: ProcessKind,
  store: MediaStore,
  now: Date,
  log?: { warn: (o: object, m: string) => void },
): Promise<ProcessedImage> {
  const sniffed = sniffImage(input.subarray(0, 4096));
  if (!sniffed.ok) throw unsupported(sniffed.reason);

  const opts = { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' as const };
  let meta: Metadata;
  try {
    meta = await sharp(input, opts).metadata();
  } catch (e) {
    if (/pixel limit/i.test(String((e as Error).message))) {
      throw new HttpError(422, 'Photo has too many pixels', 'image_too_large');
    }
    throw unsupported('corrupt');
  }
  if (meta.format !== sniffed.format || (meta.pages ?? 1) !== 1) throw unsupported('corrupt');
  if (!meta.width || !meta.height) throw unsupported('corrupt');
  if (meta.width * meta.height > MAX_INPUT_PIXELS) {
    throw new HttpError(422, 'Photo has too many pixels', 'image_too_large');
  }

  // Orientation 5-8 swap the stored width and height.
  const swapped = (meta.orientation ?? 1) >= 5;
  const srcW = swapped ? meta.height : meta.width;
  const srcH = swapped ? meta.width : meta.height;
  if (Math.min(srcW, srcH) < (kind === 'avatar' ? AVATAR_MIN_SHORT_SIDE : MIN_SHORT_SIDE)) {
    throw new HttpError(422, 'Photo is too small', 'image_too_small');
  }

  const { min, max } = ASPECT[kind];
  const rect = clampAspect(srcW, srcH, min, max);

  let encoded: Encoded;
  try {
    encoded = await encodeVariants(input, opts, rect, kind === 'avatar', log);
  } catch (e) {
    if (/pixel limit/i.test(String((e as Error).message))) {
      throw new HttpError(422, 'Photo has too many pixels', 'image_too_large');
    }
    throw unsupported('corrupt');
  }
  const { fullBuf, mediumBuf, thumbBuf, fullSize, mediumSize, thumbSize, blurhash } = encoded;

  const prefix = newKey(kind, now);
  const put = async (name: string, buf: Buffer, w: number, h: number): Promise<StoredVariant> => {
    const key = `${prefix}/${name}.webp`;
    await store.put(key, buf, 'image/webp');
    return { key, width: w, height: h, bytes: buf.length };
  };
  const stored: StoredVariant[] = [];
  try {
    const full = await put('full', fullBuf, fullSize.width, fullSize.height);
    stored.push(full);
    let medium: StoredVariant = full;
    if (mediumBuf !== fullBuf) {
      medium = await put('medium', mediumBuf, mediumSize.width, mediumSize.height);
      stored.push(medium);
    }
    let thumb: StoredVariant = full;
    if (thumbBuf !== fullBuf) {
      thumb = await put('thumb', thumbBuf, thumbSize, thumbSize);
      stored.push(thumb);
    }
    return {
      width: fullSize.width,
      height: fullSize.height,
      blurhash,
      variants: { full, medium, thumb },
    };
  } catch (e) {
    await Promise.allSettled(stored.map((v) => store.delete(v.key)));
    throw e;
  }
}

interface Encoded {
  fullBuf: Buffer;
  mediumBuf: Buffer;
  thumbBuf: Buffer;
  fullSize: { width: number; height: number };
  mediumSize: { width: number; height: number };
  thumbSize: number;
  blurhash: string;
}

async function encodeVariants(
  input: Buffer,
  opts: { limitInputPixels: number; failOn: 'error' },
  rect: { left: number; top: number; width: number; height: number },
  avatar: boolean,
  log?: { warn: (o: object, m: string) => void },
): Promise<Encoded> {
  // Decode once: rotate, crop, then work from a lossless intermediate. No metadata is kept.
  const base = await sharp(input, opts)
    .rotate()
    .extract({ left: rect.left, top: rect.top, width: rect.width, height: rect.height })
    .toColourspace('srgb')
    .png({ compressionLevel: 1 })
    .toBuffer();

  const fullSize = fitInside(
    rect.width,
    rect.height,
    avatar ? AVATAR_SIZE : VARIANTS.full.longSide,
  );
  const fullBuf = await encodeFull(base, fullSize, log);
  const mediumSize = fitInside(rect.width, rect.height, VARIANTS.medium.longSide);
  const mediumBuf =
    mediumSize.width >= fullSize.width
      ? fullBuf
      : await sharp(base)
          .resize(mediumSize.width, mediumSize.height)
          .webp({ quality: MEDIUM_QUALITY })
          .toBuffer();
  // A profile photo is stored at one size: the thumb is the full file.
  const thumbSize = avatar
    ? fullSize.width
    : Math.min(VARIANTS.thumb.size, Math.min(rect.width, rect.height));
  const thumbBuf = avatar
    ? fullBuf
    : await sharp(base)
        .resize(thumbSize, thumbSize, { fit: 'cover' })
        .webp({ quality: THUMB_QUALITY })
        .toBuffer();

  const raw = await sharp(base)
    .resize(BLURHASH_SAMPLE, BLURHASH_SAMPLE, { fit: 'inside' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const comps = blurhashComponents(fullSize.width, fullSize.height);
  const blurhash = encode(
    new Uint8ClampedArray(raw.data),
    raw.info.width,
    raw.info.height,
    comps.x,
    comps.y,
  );
  return { fullBuf, mediumBuf, thumbBuf, fullSize, mediumSize, thumbSize, blurhash };
}

async function encodeFull(
  base: Buffer,
  size: { width: number; height: number },
  log?: { warn: (o: object, m: string) => void },
): Promise<Buffer> {
  const sizes: number[] = [];
  let buf: Buffer = Buffer.alloc(0);
  for (let q = pickQuality(sizes); q !== null; q = pickQuality(sizes)) {
    buf = await sharp(base).resize(size.width, size.height).webp({ quality: q }).toBuffer();
    sizes.push(buf.length);
  }
  if (buf.length > FULL_MAX_BYTES) {
    log?.warn({ bytes: buf.length }, 'full image above 300 KB at the lowest quality');
  }
  return buf;
}
