import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { leadSuppressionKey, suppressionDigest } from './lead-suppression';

const SECRET = 'test-scan-secret-test-scan-secret-123';

describe('lead suppression digests', () => {
  it('derive their key from SCAN_QR_SECRET with their own label (never the check-in key)', () => {
    const key = leadSuppressionKey(SECRET);
    expect(key.equals(createHmac('sha256', SECRET).update('lead-suppression-v1').digest())).toBe(
      true,
    );
    const deskKey = createHmac('sha256', SECRET).update('member-check-in-v1').digest();
    expect(key.equals(deskKey)).toBe(false);
  });

  it('are stable, 64 hex characters, and hold nothing of the value', () => {
    const key = leadSuppressionKey(SECRET);
    const d = suppressionDigest(key, 'phone', '+919000500001');
    expect(d).toMatch(/^[0-9a-f]{64}$/);
    expect(suppressionDigest(key, 'phone', '+919000500001')).toBe(d);
    expect(d).not.toContain('9000500001');
  });

  it('separate a mobile from a lead id with the same text, and change when the secret is rotated', () => {
    const key = leadSuppressionKey(SECRET);
    expect(suppressionDigest(key, 'phone', '123')).not.toBe(suppressionDigest(key, 'lead', '123'));
    const rotated = leadSuppressionKey(`${SECRET}-rotated`);
    expect(suppressionDigest(rotated, 'phone', '+919000500001')).not.toBe(
      suppressionDigest(key, 'phone', '+919000500001'),
    );
  });
});
