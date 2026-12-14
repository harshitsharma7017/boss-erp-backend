import { IMAGE_UPLOAD_MAX_BYTES } from '../../contract';

export const MAX_UPLOAD_BYTES = IMAGE_UPLOAD_MAX_BYTES;
/** Decompression-bomb guard. */
export const MAX_INPUT_PIXELS = 40_000_000;
export const MIN_SHORT_SIDE = 320;
/** Profile photos: one square size, and a lower floor than Community photos. */
export const AVATAR_SIZE = 512;
export const AVATAR_MIN_SHORT_SIDE = 128;

export const VARIANTS = {
  full: { longSide: 1080 },
  medium: { longSide: 640 },
  thumb: { size: 400 },
} as const;

export const QUALITY_LADDER = [75, 65, 55] as const;
export const FULL_MAX_BYTES = 300 * 1024;
export const MEDIUM_QUALITY = 70;
export const THUMB_QUALITY = 70;
export const BLURHASH_SAMPLE = 32;

/** width / height. Posts and events: 4:5 to 1.91:1. Stories: 9:16 to 1.91:1. */
export const ASPECT = {
  post: { min: 4 / 5, max: 1.91 },
  story: { min: 9 / 16, max: 1.91 },
  event: { min: 4 / 5, max: 1.91 },
  avatar: { min: 1, max: 1 },
  /** Diet photos use the story range so portrait plates are not cropped. */
  meal: { min: 9 / 16, max: 1.91 },
} as const;

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Centre crop that brings width/height into [min, max]. Returns the full frame when already inside. */
export function clampAspect(w: number, h: number, min: number, max: number): Rect {
  const ratio = w / h;
  if (ratio > max) {
    const width = Math.max(1, Math.floor(h * max));
    return { left: Math.floor((w - width) / 2), top: 0, width, height: h };
  }
  if (ratio < min) {
    const height = Math.max(1, Math.floor(w / min));
    return { left: 0, top: Math.floor((h - height) / 2), width: w, height };
  }
  return { left: 0, top: 0, width: w, height: h };
}

/** Largest size with the long side at most longSide. Never upscales. */
export function fitInside(
  w: number,
  h: number,
  longSide: number,
): { width: number; height: number } {
  const long = Math.max(w, h);
  if (long <= longSide) return { width: w, height: h };
  const f = longSide / long;
  return { width: Math.max(1, Math.round(w * f)), height: Math.max(1, Math.round(h * f)) };
}

/** Next quality rung given the byte sizes of earlier attempts, or null when done or out of rungs. */
export function pickQuality(sizesSoFar: readonly number[]): number | null {
  const last = sizesSoFar[sizesSoFar.length - 1];
  if (last !== undefined && last <= FULL_MAX_BYTES) return null;
  return QUALITY_LADDER[sizesSoFar.length] ?? null;
}

export function blurhashComponents(w: number, h: number): { x: number; y: number } {
  return h > w ? { x: 4, y: 5 } : { x: 5, y: 4 };
}
