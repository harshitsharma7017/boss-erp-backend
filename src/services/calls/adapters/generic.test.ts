import { describe, expect, it } from 'vitest';
import { adapterFor } from './index';
import { genericCallAdapter as a, signGenericCall } from './generic';

const SECRET = 'c'.repeat(32);
const NOW = new Date('2026-12-18T05:00:00Z');
const ts = (offset = 0) => String(Math.floor(NOW.getTime() / 1000) + offset);
const body = Buffer.from(
  JSON.stringify({
    event: 'call.completed',
    callId: 'c1',
    startedAt: '2026-12-18T04:58:00Z',
    endedAt: null,
    durationSec: 90,
    from: '+919000771031',
    language: 'en',
    classification: 'unknown',
  }),
);
const headers = (t: string, sig: string) => ({ 'x-boss-timestamp': t, 'x-boss-signature': sig });
const good = (offset = 0) => headers(ts(offset), signGenericCall(SECRET, ts(offset), body));

describe('generic call adapter: verify (RB-61)', () => {
  it('accepts a valid signature, up to 300 seconds off', () => {
    expect(a.verify(good(), body, SECRET, NOW)).toBe(true);
    expect(a.verify(good(300), body, SECRET, NOW)).toBe(true);
    expect(a.verify(good(-300), body, SECRET, NOW)).toBe(true);
  });

  it('refuses a timestamp 301 seconds off, in either direction', () => {
    expect(a.verify(good(301), body, SECRET, NOW)).toBe(false);
    expect(a.verify(good(-301), body, SECRET, NOW)).toBe(false);
  });

  it('refuses missing, malformed and wrong signatures and a wrong secret', () => {
    expect(a.verify({}, body, SECRET, NOW)).toBe(false);
    expect(a.verify({ 'x-boss-timestamp': ts() }, body, SECRET, NOW)).toBe(false);
    expect(a.verify(headers(ts(), 'zz'), body, SECRET, NOW)).toBe(false);
    expect(a.verify(headers(ts(), 'A'.repeat(64)), body, SECRET, NOW)).toBe(false);
    expect(a.verify(headers(ts(), '0'.repeat(64)), body, SECRET, NOW)).toBe(false);
    expect(a.verify(good(), body, 'd'.repeat(32), NOW)).toBe(false);
    expect(a.verify(headers('abc', signGenericCall(SECRET, 'abc', body)), body, SECRET, NOW)).toBe(
      false,
    );
  });

  it('refuses a body changed after signing, and a timestamp changed after signing', () => {
    const h = good();
    expect(a.verify(h, Buffer.concat([body, Buffer.from(' ')]), SECRET, NOW)).toBe(false);
    expect(a.verify({ ...h, 'x-boss-timestamp': ts(1) }, body, SECRET, NOW)).toBe(false);
  });

  it('refuses repeated headers (an array) without throwing', () => {
    expect(
      a.verify({ 'x-boss-timestamp': [ts(), ts()], 'x-boss-signature': 'a' }, body, SECRET, NOW),
    ).toBe(false);
  });
});

describe('generic call adapter: parse', () => {
  it('reads a valid event and throws a generic error for anything else', () => {
    expect(a.parse(body).callId).toBe('c1');
    expect(() => a.parse(Buffer.from('{not json'))).toThrow('invalid event');
    expect(() => a.parse(Buffer.from('{"event":"call.completed","from":"+919000771031"}'))).toThrow(
      /^invalid event$/,
    );
  });
});

describe('adapterFor', () => {
  it('is null unless configured', () => {
    expect(adapterFor({ calls: { provider: null, configured: false } })).toBeNull();
    expect(adapterFor({ calls: { provider: 'generic', configured: true } })?.name).toBe('generic');
  });
});
