import { readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpError } from '../../lib/http-error';
import {
  fakeHeic,
  fakeMp4,
  fakeSvg,
  makeAnimatedGif,
  makeAnimatedWebp,
  makeApng,
  makeJpeg,
  makePng,
  makeStillGif,
  makeWebp,
  polyglotJpeg,
  tempMediaDir,
} from '../../test/media-fixtures';
import { LocalDiskMediaStore } from './local-store';
import { Limiter } from './limiter';
import { processImage } from './process-image';

let dir: string;
let cleanup: () => Promise<void>;
let store: LocalDiskMediaStore;
const now = new Date('2026-12-11T10:00:00Z');

beforeAll(async () => {
  ({ dir, cleanup } = await tempMediaDir());
  store = new LocalDiskMediaStore(dir, '/media/u');
});
afterAll(() => cleanup());

const read = (key: string) => readFile(path.join(dir, key));

async function expectReject(buf: Buffer, status: number, code: string, reason?: string) {
  const err = (await processImage(buf, 'post', store, now).catch((e) => e)) as HttpError;
  expect(err).toBeInstanceOf(HttpError);
  expect(err.status).toBe(status);
  expect(err.code).toBe(code);
  if (reason) expect(err.details).toEqual({ reason });
}

describe('processImage', () => {
  it('compresses a big noisy photo to WebP variants within the size policy', async () => {
    const src = await makeJpeg({ w: 4000, h: 3000, noise: true });
    const out = await processImage(src, 'post', store, now);
    expect(Math.max(out.variants.full.width, out.variants.full.height)).toBeLessThanOrEqual(1080);
    expect(out.variants.full.bytes).toBeLessThanOrEqual(300 * 1024);
    expect(Math.max(out.variants.medium.width, out.variants.medium.height)).toBe(640);
    expect(out.variants.thumb.width).toBe(400);
    expect(out.variants.thumb.height).toBe(400);
    expect(out.blurhash.length).toBeGreaterThan(10);
    for (const v of Object.values(out.variants)) {
      const meta = await sharp(await read(v.key)).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.width).toBe(v.width);
      expect(v.key).toMatch(/^post\/2026\/12\/[\w-]{22}\/(full|medium|thumb)\.webp$/);
    }
  });

  it('strips EXIF and GPS and applies the orientation', async () => {
    const src = await makeJpeg({ w: 800, h: 600, exifGps: true, orientation: 6 });
    const srcMeta = await sharp(src).metadata();
    expect(srcMeta.exif).toBeDefined();
    const out = await processImage(src, 'post', store, now);
    // orientation 6 swaps: 600 wide x 800 tall, a 3:4 frame inside the 4:5..1.91:1 range is cropped to 4:5
    expect(out.height).toBeGreaterThan(out.width);
    for (const v of Object.values(out.variants)) {
      const buf = await read(v.key);
      const meta = await sharp(buf).metadata();
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
      expect(meta.icc).toBeUndefined();
      expect(buf.includes(Buffer.from('Secret-1'))).toBe(false);
      expect(buf.includes(Buffer.from('GPS'))).toBe(false);
    }
  });

  it('centre-crops posts to 4:5 and stories to 9:16', async () => {
    const tall = await makeJpeg({ w: 1000, h: 3000 });
    const post = await processImage(tall, 'post', store, now);
    expect(post.width / post.height).toBeCloseTo(0.8, 1);
    const story = await processImage(tall, 'story', store, now);
    expect(story.width / story.height).toBeCloseTo(9 / 16, 1);
    const wide = await processImage(await makeJpeg({ w: 4000, h: 1000 }), 'post', store, now);
    expect(wide.width / wide.height).toBeLessThanOrEqual(1.92);
  });

  it('points medium at full when the source is small', async () => {
    const out = await processImage(await makeJpeg({ w: 500, h: 500 }), 'post', store, now);
    expect(out.variants.medium.key).toBe(out.variants.full.key);
  });

  it('accepts png and still webp', async () => {
    await processImage(await makePng(), 'post', store, now);
    await processImage(await makeWebp(), 'post', store, now);
  });

  it('rejects by content: renamed video, gif, animations, heic, svg, polyglot', async () => {
    await expectReject(fakeMp4(), 415, 'unsupported_image', 'video');
    await expectReject(await makeStillGif(), 415, 'unsupported_image', 'gif');
    await expectReject(await makeAnimatedGif(), 415, 'unsupported_image', 'gif');
    await expectReject(await makeAnimatedWebp(), 415, 'unsupported_image', 'animated_webp');
    await expectReject(await makeApng(), 415, 'unsupported_image', 'animated_png');
    await expectReject(fakeHeic(), 415, 'unsupported_image', 'heic');
    await expectReject(fakeSvg(), 415, 'unsupported_image', 'svg');
    await expectReject(polyglotJpeg(), 415, 'unsupported_image', 'corrupt');
  });

  it('rejects images that are too small or have too many pixels', async () => {
    await expectReject(await makeJpeg({ w: 200, h: 200 }), 422, 'image_too_small');
    const huge = await sharp({
      create: { width: 8000, height: 6000, channels: 3, background: 'white' },
    })
      .jpeg({ quality: 1 })
      .toBuffer();
    await expectReject(huge, 422, 'image_too_large');
  });
});

describe('Limiter', () => {
  it('runs at most two at once and times out waiters with media_busy', async () => {
    const lim = new Limiter(2, 30);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const a = lim.run(() => gate);
    const b = lim.run(() => gate);
    const c = await lim.run(async () => 1).catch((e) => e);
    expect(c).toBeInstanceOf(HttpError);
    expect((c as HttpError).status).toBe(503);
    expect((c as HttpError).code).toBe('media_busy');
    release();
    await Promise.all([a, b]);
    await expect(lim.run(async () => 2)).resolves.toBe(2);
  });
});
