import { describe, expect, it } from 'vitest';
import { assertNoPersonalData, assertNoPhone } from './assert-no-phone';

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

describe('assertNoPersonalData', () => {
  it('passes the public user shape', () => {
    expect(() =>
      assertNoPersonalData({ member: { id: 'a', firstName: 'Kabir', role: 'member' }, score: 90 }),
    ).not.toThrow();
  });
  it.each(['email', 'lastName', 'dateOfBirth', 'dob', 'age', 'gender', 'passwordHash', 'phone'])(
    'fails on key %s',
    (key) => {
      expect(() => assertNoPersonalData({ nested: [{ [key]: 'x' }] })).toThrow();
    },
  );
  it('fails on an email-like value and a phone-like value', () => {
    expect(() => assertNoPersonalData({ bio: 'mail me at a@b.co' })).toThrow();
    expect(() => assertNoPersonalData({ bio: 'call 9876543210' })).toThrow();
  });
  it('honours an explicit exception', () => {
    expect(() =>
      assertNoPersonalData({ gender: 'female' }, { allowKeys: ['gender'] }),
    ).not.toThrow();
    expect(() => assertNoPersonalData({ gender: 'female' })).toThrow();
  });
  it('does not mistake message or language for age', () => {
    expect(() => assertNoPersonalData({ message: 'x', language: 'en' })).not.toThrow();
  });
  it('extraKeys adds forbidden keys such as exif and gps', () => {
    for (const key of ['exif', 'GPS', 'filename', 'key']) {
      expect(() =>
        assertNoPersonalData(
          { media: [{ [key]: 'x' }] },
          { extraKeys: ['exif', 'gps', 'filename', 'key'] },
        ),
      ).toThrow();
    }
    expect(() => assertNoPersonalData({ exif: 'x' })).not.toThrow();
  });
});
