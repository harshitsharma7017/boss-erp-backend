import { containsContactInfo } from '../safety/contact-filter';

export type TextCode = 'caption' | 'comment';
export type TextResult<C extends TextCode = TextCode> =
  | { ok: true; text: string }
  | { ok: false; code: `${C}_too_long` | `${C}_contact_info` | `${C}_empty` };
export type CaptionResult = TextResult<'caption'>;

/** Trims, bounds the length and rejects contact details. `code` picks the error prefix. */
export function validateText<C extends TextCode>(
  text: string,
  max: number,
  opts: { allowEmpty: boolean; code: C },
): TextResult<C> {
  const t = text.trim();
  if (t === '' && !opts.allowEmpty) return { ok: false, code: `${opts.code}_empty` };
  if ([...t].length > max) return { ok: false, code: `${opts.code}_too_long` };
  if (containsContactInfo(t)) return { ok: false, code: `${opts.code}_contact_info` };
  return { ok: true, text: t };
}

export function validateCaption(text: string, max: number): CaptionResult {
  return validateText(text, max, { allowEmpty: true, code: 'caption' });
}
