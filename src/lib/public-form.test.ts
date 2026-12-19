import { describe, expect, it } from 'vitest';
import { checkFormToken, makeFormToken, mobileLimitId, publicLimitKey } from './public-form';

const SECRET = 'test-scan-secret-test-scan-secret-123';
const T0 = new Date('2026-12-16T06:00:00Z');
const at = (s: number) => new Date(T0.getTime() + s * 1000);

describe('form token', () => {
  it('is ok between 3 seconds and 2 hours old', () => {
    const t = makeFormToken(SECRET, T0);
    expect(t).toMatch(/^v1\.\d+\.[A-Za-z0-9_-]{22}$/);
    expect(checkFormToken(SECRET, t, at(0))).toBe('too_fast');
    expect(checkFormToken(SECRET, t, at(2.9))).toBe('too_fast');
    expect(checkFormToken(SECRET, t, at(3))).toBe('ok');
    expect(checkFormToken(SECRET, t, at(7200))).toBe('ok');
    expect(checkFormToken(SECRET, t, at(7201))).toBe('expired');
  });

  it('rejects forged, edited, foreign and malformed tokens', () => {
    const t = makeFormToken(SECRET, T0);
    expect(checkFormToken('another-secret-another-secret-12345', t, at(10))).toBe('bad');
    const parts = t.split('.');
    expect(checkFormToken(SECRET, `v1.${Number(parts[1]) - 60_000}.${parts[2]}`, at(100))).toBe(
      'bad',
    );
    expect(checkFormToken(SECRET, `${t.slice(0, -1)}A`, at(10))).toBe('bad');
    for (const junk of ['', 'v1', 'v1.1.2', 'x'.repeat(200)]) {
      expect(checkFormToken(SECRET, junk, at(10))).toBe('bad');
    }
  });

  it('rejects a token from the future beyond the allowed skew', () => {
    const t = makeFormToken(SECRET, at(60));
    expect(checkFormToken(SECRET, t, T0)).toBe('bad');
  });
});

describe('mobileLimitId', () => {
  it('holds no mobile and changes with the day', () => {
    const key = publicLimitKey(SECRET);
    const a = mobileLimitId(key, '+919000770001', '2026-12-16');
    expect(a).not.toContain('9000770001');
    expect(a).toMatch(/^[0-9a-f]{64}\|2026-12-16$/);
    expect(mobileLimitId(key, '+919000770001', '2026-12-17')).not.toBe(a);
  });
});
