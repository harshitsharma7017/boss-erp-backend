import { describe, expect, it } from 'vitest';
import { sniffImage } from './sniff';
import {
  ASPECT,
  FULL_MAX_BYTES,
  blurhashComponents,
  clampAspect,
  fitInside,
  pickQuality,
} from './policy';

const bytes = (...parts: (string | number[])[]) => {
  const out: number[] = [];
  for (const p of parts) {
    if (typeof p === 'string') for (const c of p) out.push(c.charCodeAt(0));
    else out.push(...p);
  }
  return new Uint8Array([...out, ...new Array(80).fill(0)]);
};
const u32be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u32le = (n: number) => u32be(n).reverse();
const ftyp = (brand: string) => bytes(u32be(24), 'ftyp', brand, [0, 0, 0, 0], brand);
const png = (chunks: string[]) =>
  bytes('\x89PNG\r\n\x1a\n', ...chunks.flatMap((c) => [u32be(0), c, [0, 0, 0, 0]]));
const webp = (chunk: string, flags = 0) =>
  bytes('RIFF', u32le(30), 'WEBP', chunk, u32le(10), [flags, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

describe('sniffImage', () => {
  it('accepts still jpeg, png and webp', () => {
    expect(sniffImage(bytes([0xff, 0xd8, 0xff, 0xe0]))).toEqual({ ok: true, format: 'jpeg' });
    expect(sniffImage(png(['IHDR', 'IDAT', 'IEND']))).toEqual({ ok: true, format: 'png' });
    expect(sniffImage(webp('VP8 '))).toEqual({ ok: true, format: 'webp' });
    expect(sniffImage(webp('VP8X', 0x10))).toEqual({ ok: true, format: 'webp' });
  });

  const rejected: [string, Uint8Array, string][] = [
    ['mp4 isom', ftyp('isom'), 'video'],
    ['mp4 mp42', ftyp('mp42'), 'video'],
    ['quicktime', ftyp('qt  '), 'video'],
    ['3gp', ftyp('3gp4'), 'video'],
    ['webm/mkv', bytes([0x1a, 0x45, 0xdf, 0xa3]), 'video'],
    ['avi', bytes('RIFF', u32le(10), 'AVI '), 'video'],
    ['flv', bytes('FLV', [1]), 'video'],
    ['mp3 id3', bytes('ID3', [3, 0]), 'audio'],
    ['mp3 frame', bytes([0xff, 0xfb, 0x90, 0x00]), 'audio'],
    ['flac', bytes('fLaC'), 'audio'],
    ['ogg', bytes('OggS'), 'audio'],
    ['wav', bytes('RIFF', u32le(10), 'WAVE'), 'audio'],
    ['m4a', ftyp('M4A '), 'audio'],
    ['still gif', bytes('GIF89a', [1, 0, 1, 0]), 'gif'],
    ['gif87a', bytes('GIF87a'), 'gif'],
    ['apng', png(['IHDR', 'acTL', 'IDAT']), 'animated_png'],
    ['animated webp (flag)', webp('VP8X', 0x02), 'animated_webp'],
    ['animated webp (ANIM)', webp('ANIM'), 'animated_webp'],
    ['heic', ftyp('heic'), 'heic'],
    ['heif mif1', ftyp('mif1'), 'heic'],
    ['avif', ftyp('avif'), 'avif'],
    ['svg', bytes('<svg xmlns="x"></svg>'), 'svg'],
    ['svg with bom and whitespace', bytes([0xef, 0xbb, 0xbf], '\n  <svg'), 'svg'],
    ['xml', bytes('<?xml version="1.0"?>'), 'svg'],
    ['pdf', bytes('%PDF-1.7'), 'unknown'],
    ['html', bytes('<html>'), 'unknown'],
    ['tiny', new Uint8Array([1, 2]), 'unknown'],
  ];
  it.each(rejected)('rejects %s', (_n, b, reason) => {
    expect(sniffImage(b)).toEqual({ ok: false, reason });
  });
});

describe('policy', () => {
  it('fitInside never upscales', () => {
    expect(fitInside(4000, 3000, 1080)).toEqual({ width: 1080, height: 810 });
    expect(fitInside(600, 800, 1080)).toEqual({ width: 600, height: 800 });
    expect(fitInside(1000, 3000, 1080)).toEqual({ width: 360, height: 1080 });
  });

  it('clampAspect centre-crops into range', () => {
    const { min, max } = ASPECT.post;
    expect(clampAspect(1000, 1000, min, max)).toEqual({
      left: 0,
      top: 0,
      width: 1000,
      height: 1000,
    });
    const wide = clampAspect(4000, 1000, min, max);
    expect(wide.height).toBe(1000);
    expect(wide.width / wide.height).toBeLessThanOrEqual(max);
    expect(wide.left).toBe(Math.floor((4000 - wide.width) / 2));
    const tall = clampAspect(1000, 3000, min, max);
    expect(tall.width).toBe(1000);
    expect(tall.width / tall.height).toBeGreaterThanOrEqual(min - 0.01);
    const story = ASPECT.story;
    expect(clampAspect(1080, 1920, story.min, story.max)).toEqual({
      left: 0,
      top: 0,
      width: 1080,
      height: 1920,
    });
  });

  it('pickQuality walks the ladder until the size fits', () => {
    expect(pickQuality([])).toBe(75);
    expect(pickQuality([FULL_MAX_BYTES + 1])).toBe(65);
    expect(pickQuality([FULL_MAX_BYTES + 1, FULL_MAX_BYTES + 1])).toBe(55);
    expect(pickQuality([FULL_MAX_BYTES + 1, FULL_MAX_BYTES + 1, FULL_MAX_BYTES + 1])).toBeNull();
    expect(pickQuality([FULL_MAX_BYTES])).toBeNull();
  });

  it('blurhash components follow orientation', () => {
    expect(blurhashComponents(800, 1000)).toEqual({ x: 4, y: 5 });
    expect(blurhashComponents(1000, 800)).toEqual({ x: 5, y: 4 });
  });
});
