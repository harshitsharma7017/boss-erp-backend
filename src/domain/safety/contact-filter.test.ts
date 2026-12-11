import { describe, expect, it } from 'vitest';
import { containsContactInfo } from './contact-filter';

describe('containsContactInfo', () => {
  it.each([
    '9876543210',
    'call +91 98765 43210',
    '98 765 432 10',
    '987-654-3210',
    '1234567',
    'me@example.com',
    'see https://x.com',
    'www.insta.com/me',
    'wa.me/9198',
    'ping t.me/abc',
  ])('flags %s', (t) => expect(containsContactInfo(t)).toBe(true));

  it.each([
    'Push pull legs, always up for a spot.',
    'Training 6 days a week, 3 sets of 12',
    'Half marathon in 2027',
    '',
  ])('allows %s', (t) => expect(containsContactInfo(t)).toBe(false));
});
