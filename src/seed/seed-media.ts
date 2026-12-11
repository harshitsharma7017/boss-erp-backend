import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { processImage, type ProcessedImage } from '../services/media/process-image';
import type { MediaStore } from '../services/media/store';
import { MEDIA_FILES } from './fixtures/feed';

const VARIANT_NAMES = ['full', 'medium', 'thumb'] as const;

/** Runs each source SVG through the real pipeline once (SVG -> PNG -> WebP variants + blurhash). */
export async function processSeedImages(store: MediaStore, now: Date): Promise<ProcessedImage[]> {
  const out: ProcessedImage[] = [];
  for (const file of MEDIA_FILES) {
    const svg = await readFile(fileURLToPath(new URL(`../../seed-media/${file}`, import.meta.url)));
    // The sources are vectors: rasterised here, then treated like any uploaded photo.
    const png = await sharp(svg).resize(1080, 1350, { fit: 'cover' }).png().toBuffer();
    out.push(await processImage(png, 'post', store, now));
  }
  return out;
}

/** Copies a processed image's files under a new, per-post prefix so removing one post never breaks another. */
export async function copyVariants(
  store: MediaStore,
  src: ProcessedImage,
  prefix: string,
): Promise<ProcessedImage> {
  const variants = {} as ProcessedImage['variants'];
  for (const name of VARIANT_NAMES) {
    const v = src.variants[name];
    const key = `${prefix}/${name}.webp`;
    await store.put(key, await store.get(v.key), 'image/webp');
    variants[name] = { ...v, key };
  }
  return { ...src, variants };
}

export async function deleteVariants(store: MediaStore, img: ProcessedImage): Promise<void> {
  const keys = new Set(VARIANT_NAMES.map((n) => img.variants[n].key));
  for (const k of keys) await store.delete(k);
}
