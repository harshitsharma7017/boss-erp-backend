import { describe, expect, it } from 'vitest';
import { assertNoPhone } from './assert-no-phone';

describe('assertNoPhone', () => {
  it('passes clean bodies, ids and timestamps', () => {
    expect(() =>
      assertNoPhone({
        id: '64f1a2b3c4d5e6f708192a3b',
        at: '2026-12-10T10:00:00.000Z',
        n: 1796888141999,
      }),
    ).not.toThrow();
  });
  it('fails on a phone key', () => {
    expect(() => assertNoPhone({ user: { phone: 'x' } })).toThrow();
  });
  it('fails on phone-like values nested in arrays', () => {
    expect(() => assertNoPhone({ items: [{ note: 'call +919000000001' }] })).toThrow();
    expect(() => assertNoPhone({ items: ['9000000001'] })).toThrow();
  });
});
