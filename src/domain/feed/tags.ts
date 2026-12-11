import { TAGS_MAX } from './constants';

const TAG = /#([\p{L}\p{M}\p{N}_]{2,30})(?![\p{L}\p{M}\p{N}_])/gu;
const HAS_LETTER = /\p{L}/u;

/** Hashtags in a caption: 2-30 letters/digits/underscores with at least one letter. Lowercased, unique, first 5. */
export function extractTags(caption: string): string[] {
  const out: string[] = [];
  for (const m of caption.matchAll(TAG)) {
    const tag = (m[1] as string).toLocaleLowerCase('en');
    if (!HAS_LETTER.test(tag) || out.includes(tag)) continue;
    out.push(tag);
    if (out.length === TAGS_MAX) break;
  }
  return out;
}

/** The same rules for the ?tag= filter. Returns null when q is not a valid tag. */
export function normalizeTag(q: string): string | null {
  const t = q.trim().replace(/^#/, '').toLocaleLowerCase('en');
  if (!/^[\p{L}\p{M}\p{N}_]{2,30}$/u.test(t) || !HAS_LETTER.test(t)) return null;
  return t;
}
