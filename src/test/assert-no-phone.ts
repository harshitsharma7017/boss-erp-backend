import { expect } from 'vitest';

// Indian mobile numbers, with or without +91, not embedded in a longer token.
const PHONE_LIKE = /(?<![\w+])(\+?91[\s-]?)?[6-9]\d{9}(?!\w)/;
const PHONE_KEY = /phone|mobile/i;
// A Mongo ObjectId rendered as hex. Its digits are random, so a run of ten can look like a mobile number.
const OBJECT_ID = /\b[0-9a-f]{24}\b/gi;

/** Removes ObjectId (24 hex) tokens, so only phone-shaped values are left to test. */
export function withoutObjectIds(text: string): string {
  return text.replace(OBJECT_ID, '""');
}

/**
 * True when the text holds a phone-shaped value: an Indian mobile (10 digits starting 6-9, optional +91)
 * that is not part of a longer token. ObjectIds and timestamps never count. Use it on JSON of audit rows.
 */
export function hasPhoneLike(text: string): boolean {
  return PHONE_LIKE.test(withoutObjectIds(text));
}

/** Deep-scans a response body for any phone key or phone-like value. Throws via expect. */
export function assertNoPhone(body: unknown, path = 'body'): void {
  if (typeof body === 'string') {
    expect(PHONE_LIKE.test(body), `phone-like value at ${path}: ${body}`).toBe(false);
    return;
  }
  if (Array.isArray(body)) {
    body.forEach((item, i) => assertNoPhone(item, `${path}[${i}]`));
    return;
  }
  if (body && typeof body === 'object') {
    for (const [key, value] of Object.entries(body)) {
      // The one allowed "phone" key: a lead count under `bySource`, keyed by the inquiry source `phone`
      // (a phone call), never a number. Only a plain integer count is let through.
      const sourceCount = key === 'phone' && path.endsWith('.bySource') && Number.isInteger(value);
      if (!sourceCount) expect(PHONE_KEY.test(key), `phone key at ${path}.${key}`).toBe(false);
      assertNoPhone(value, `${path}.${key}`);
    }
    return;
  }
  if (typeof body === 'number') {
    expect(PHONE_LIKE.test(String(body)), `phone-like number at ${path}`).toBe(false);
  }
}

const PERSONAL_KEYS = new Set(
  ['email', 'lastName', 'dateOfBirth', 'dob', 'age', 'gender', 'passwordHash'].map((k) =>
    k.toLowerCase(),
  ),
);
const EMAIL_LIKE = /[^\s@"]+@[^\s@"]+\.[a-z]{2,}/i;

/**
 * assertNoPhone plus forbidden personal keys (email, lastName, dateOfBirth, dob, age, gender,
 * passwordHash) and email-like values. `allowKeys` lists exceptions, e.g. the caller's own gender;
 * `extraKeys` adds more forbidden keys (feed and media use exif, gps, filename, key, path ...).
 */
export function assertNoPersonalData(
  body: unknown,
  opts: { allowKeys?: string[]; extraKeys?: string[]; path?: string } = {},
): void {
  const path = opts.path ?? 'body';
  assertNoPhone(body, path);
  const allow = new Set((opts.allowKeys ?? []).map((k) => k.toLowerCase()));
  const forbidden = new Set([
    ...PERSONAL_KEYS,
    ...(opts.extraKeys ?? []).map((k) => k.toLowerCase()),
  ]);
  const walk = (value: unknown, at: string): void => {
    if (typeof value === 'string') {
      expect(EMAIL_LIKE.test(value), `email-like value at ${at}: ${value}`).toBe(false);
    } else if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, `${at}[${i}]`));
    } else if (value && typeof value === 'object') {
      for (const [key, v] of Object.entries(value)) {
        const k = key.toLowerCase();
        expect(!forbidden.has(k) || allow.has(k), `personal key at ${at}.${key}`).toBe(true);
        walk(v, `${at}.${key}`);
      }
    }
  };
  walk(body, path);
}
