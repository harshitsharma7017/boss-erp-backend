import { containsContactInfo } from '../safety/contact-filter';

export type CaptionResult =
  { ok: true; text: string } | { ok: false; code: 'caption_too_long' | 'caption_contact_info' };

export function validateCaption(text: string, max: number): CaptionResult {
  const t = text.trim();
  if ([...t].length > max) return { ok: false, code: 'caption_too_long' };
  if (containsContactInfo(t)) return { ok: false, code: 'caption_contact_info' };
  return { ok: true, text: t };
}
