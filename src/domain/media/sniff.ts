import type { ImageRejectReason } from '../../contract';

export type SniffResult =
  { ok: true; format: 'jpeg' | 'png' | 'webp' } | { ok: false; reason: ImageRejectReason };

const reject = (reason: ImageRejectReason): SniffResult => ({ ok: false, reason });

function ascii(b: Uint8Array, start: number, len: number): string {
  let s = '';
  for (let i = start; i < start + len && i < b.length; i++)
    s += String.fromCharCode(b[i] as number);
  return s;
}

function u32be(b: Uint8Array, o: number): number {
  return (
    (((b[o] ?? 0) << 24) | ((b[o + 1] ?? 0) << 16) | ((b[o + 2] ?? 0) << 8) | (b[o + 3] ?? 0)) >>> 0
  );
}
function u32le(b: Uint8Array, o: number): number {
  return (
    ((b[o] ?? 0) | ((b[o + 1] ?? 0) << 8) | ((b[o + 2] ?? 0) << 16) | ((b[o + 3] ?? 0) << 24)) >>> 0
  );
}

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'heim', 'heis', 'hevx', 'mif1', 'msf1']);
const AVIF_BRANDS = new Set(['avif', 'avis']);
const AUDIO_BRANDS = new Set(['M4A ', 'M4B ', 'M4P ']);

function sniffPng(b: Uint8Array): SniffResult {
  let o = 8;
  for (let n = 0; n < 1000 && o + 8 <= b.length; n++) {
    const len = u32be(b, o);
    const type = ascii(b, o + 4, 4);
    if (type === 'acTL') return reject('animated_png');
    if (type === 'IDAT' || type === 'IEND') break;
    o += 12 + len;
  }
  return { ok: true, format: 'png' };
}

function sniffWebp(b: Uint8Array): SniffResult {
  let o = 12;
  for (let n = 0; n < 1000 && o + 8 <= b.length; n++) {
    const type = ascii(b, o, 4);
    const len = u32le(b, o + 4);
    if (type === 'ANIM' || type === 'ANMF') return reject('animated_webp');
    if (type === 'VP8X' && ((b[o + 8] ?? 0) & 0x02) !== 0) return reject('animated_webp');
    if (type === 'VP8 ' || type === 'VP8L') break;
    o += 8 + len + (len % 2);
  }
  return { ok: true, format: 'webp' };
}

/**
 * Decides the file type from its bytes alone. The file name and the client's MIME header are never
 * consulted. Only still JPEG, PNG and WebP pass.
 */
export function sniffImage(bytes: Uint8Array): SniffResult {
  const b = bytes;
  if (b.length < 4) return reject('unknown');

  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ok: true, format: 'jpeg' };
  if (ascii(b, 0, 8) === '\x89PNG\r\n\x1a\n') return sniffPng(b);
  const head6 = ascii(b, 0, 6);
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return reject('gif');

  if (ascii(b, 0, 4) === 'RIFF') {
    const form = ascii(b, 8, 4);
    if (form === 'WEBP') return sniffWebp(b);
    if (form === 'AVI ') return reject('video');
    if (form === 'WAVE') return reject('audio');
    return reject('unknown');
  }

  if (ascii(b, 4, 4) === 'ftyp') {
    const brand = ascii(b, 8, 4);
    if (HEIC_BRANDS.has(brand)) return reject('heic');
    if (AVIF_BRANDS.has(brand)) return reject('avif');
    if (AUDIO_BRANDS.has(brand)) return reject('audio');
    return reject('video'); // isom, mp41, mp42, qt, M4V, 3gp*, 3g2*, avc1 and every other ISO-BMFF brand
  }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return reject('video');
  if (ascii(b, 0, 3) === 'FLV') return reject('video');
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0xba) return reject('video');
  if (b[0] === 0x47 && b.length > 188 && b[188] === 0x47) return reject('video');
  if (ascii(b, 4, 4) === 'moov' || ascii(b, 4, 4) === 'mdat' || ascii(b, 4, 4) === 'wide') {
    return reject('video'); // QuickTime without ftyp
  }

  if (ascii(b, 0, 3) === 'ID3' || ascii(b, 0, 4) === 'fLaC' || ascii(b, 0, 4) === 'OggS') {
    return reject('audio');
  }
  if (ascii(b, 0, 4) === 'FORM' && ascii(b, 8, 4).startsWith('AIF')) return reject('audio');
  if (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0) return reject('audio'); // MPEG audio frame sync

  // SVG and other text: skip a UTF-8 BOM and whitespace, then look for the root tag.
  let i = 0;
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) i = 3;
  while (i < b.length && (b[i] === 0x20 || b[i] === 0x09 || b[i] === 0x0a || b[i] === 0x0d)) i++;
  const text = ascii(b, i, 64).toLowerCase();
  if (text.startsWith('<svg') || text.startsWith('<?xml') || text.startsWith('<!doctype svg')) {
    return reject('svg');
  }
  return reject('unknown');
}
