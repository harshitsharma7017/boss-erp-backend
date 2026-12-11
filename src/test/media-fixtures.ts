import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp, { type Raw, type Sharp } from 'sharp';

/** Noisy RGB image so the encoder cannot shrink it to nothing. */
export async function noisy(w: number, h: number): Promise<{ data: Buffer; raw: Raw }> {
  const data = Buffer.alloc(w * h * 3);
  let seed = 12345;
  for (let i = 0; i < data.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    data[i] = seed >> 16;
  }
  return { data, raw: { width: w, height: h, channels: 3 } };
}

export async function makeJpeg(
  opts: {
    w?: number;
    h?: number;
    exifGps?: boolean;
    orientation?: number;
    noise?: boolean;
    quality?: number;
  } = {},
): Promise<Buffer> {
  const w = opts.w ?? 800;
  const h = opts.h ?? 1000;
  let img: Sharp;
  if (opts.noise) {
    const n = await noisy(w, h);
    img = sharp(n.data, { raw: n.raw });
  } else {
    img = sharp({
      create: { width: w, height: h, channels: 3, background: { r: 200, g: 80, b: 40 } },
    });
  }
  if (opts.exifGps) {
    img = img.withExif({
      IFD0: { Make: 'TestCam', Model: 'Secret-1' },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '28/1 36/1 0/1',
        GPSLongitudeRef: 'E',
        GPSLongitude: '77/1 12/1 0/1',
      },
    });
  }
  if (opts.orientation) img = img.withMetadata({ orientation: opts.orientation });
  return img.jpeg({ quality: opts.quality ?? 90 }).toBuffer();
}

export const makePng = (w = 600, h = 600) =>
  sharp({ create: { width: w, height: h, channels: 3, background: '#336699' } })
    .png()
    .toBuffer();
export const makeWebp = (w = 600, h = 600) =>
  sharp({ create: { width: w, height: h, channels: 3, background: '#996633' } })
    .webp()
    .toBuffer();

export async function makeAnimatedGif(): Promise<Buffer> {
  const f = await sharp({ create: { width: 40, height: 40, channels: 3, background: 'red' } })
    .raw()
    .toBuffer();
  const g = await sharp({ create: { width: 40, height: 40, channels: 3, background: 'blue' } })
    .raw()
    .toBuffer();
  return sharp(Buffer.concat([f, g]), {
    raw: { width: 40, height: 80, channels: 3, pageHeight: 40 },
  })
    .gif({ loop: 0, delay: [100, 100] })
    .toBuffer();
}
export async function makeStillGif(): Promise<Buffer> {
  return sharp({ create: { width: 40, height: 40, channels: 3, background: 'red' } })
    .gif()
    .toBuffer();
}
export async function makeAnimatedWebp(): Promise<Buffer> {
  const f = await sharp({ create: { width: 40, height: 40, channels: 3, background: 'red' } })
    .raw()
    .toBuffer();
  const g = await sharp({ create: { width: 40, height: 40, channels: 3, background: 'blue' } })
    .raw()
    .toBuffer();
  return sharp(Buffer.concat([f, g]), {
    raw: { width: 40, height: 80, channels: 3, pageHeight: 40 },
  })
    .webp({ loop: 0, delay: [100, 100] })
    .toBuffer();
}

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
/** A PNG with an acTL chunk before IDAT (what an APNG looks like to a sniffer). */
export async function makeApng(): Promise<Buffer> {
  const png = await makePng(40, 40);
  const ihdrEnd = 8 + 25; // signature + IHDR chunk
  const data = Buffer.from([0, 0, 0, 2, 0, 0, 0, 0]);
  const type = Buffer.from('acTL');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
  return Buffer.concat([png.subarray(0, ihdrEnd), len, type, data, crc, png.subarray(ihdrEnd)]);
}

const be = (n: number) =>
  Buffer.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
export const fakeMp4 = () =>
  Buffer.concat([
    be(24),
    Buffer.from('ftypisom'),
    be(512),
    Buffer.from('isomiso2'),
    Buffer.alloc(4000, 7),
  ]);
export const fakeHeic = () =>
  Buffer.concat([
    be(24),
    Buffer.from('ftypheic'),
    be(0),
    Buffer.from('heicmif1'),
    Buffer.alloc(4000, 7),
  ]);
export const fakeWebm = () =>
  Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(2000, 3)]);
export const fakeMp3 = () => Buffer.concat([Buffer.from('ID3'), Buffer.alloc(2000, 3)]);
export const fakeSvg = () =>
  Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="500" height="500"></svg>');
export const fakePdf = () => Buffer.from('%PDF-1.7\n' + 'x'.repeat(2000));
/** JPEG magic bytes followed by garbage: passes the sniff, fails the decode. */
export const polyglotJpeg = () =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 9)]);

export async function tempMediaDir(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'boss-media-'));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}
