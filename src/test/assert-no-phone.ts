import { expect } from 'vitest';

// Indian mobile numbers, with or without +91, not embedded in a longer token.
const PHONE_LIKE = /(?<![\w+])(\+?91[\s-]?)?[6-9]\d{9}(?!\w)/;
const PHONE_KEY = /phone|mobile/i;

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
      expect(PHONE_KEY.test(key), `phone key at ${path}.${key}`).toBe(false);
      assertNoPhone(value, `${path}.${key}`);
    }
    return;
  }
  if (typeof body === 'number') {
    expect(PHONE_LIKE.test(String(body)), `phone-like number at ${path}`).toBe(false);
  }
}
