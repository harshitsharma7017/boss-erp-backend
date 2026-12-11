import { describe, expect, it } from 'vitest';
import {
  cursorFilter,
  decodeCursor,
  encodeCursor,
  extractTags,
  feedEligibility,
  groupStories,
  hiddenAuthorIds,
  likeTransition,
  normalizeTag,
  validateCaption,
  validateText,
} from './index';

const adult = new Date('1995-06-15T00:00:00Z');
const base = { role: 'member', status: 'active', dateOfBirth: adult };

describe('feedEligibility', () => {
  const today = '2026-12-11';
  it('truth table', () => {
    expect(feedEligibility(base, today)).toEqual({ ok: true });
    expect(feedEligibility({ ...base, role: 'trainer' }, today)).toEqual({
      ok: false,
      reason: 'not_member',
    });
    expect(feedEligibility({ ...base, status: 'suspended' }, today)).toEqual({
      ok: false,
      reason: 'not_member',
    });
    expect(feedEligibility({ ...base, feedRestrictedAt: new Date() }, today)).toEqual({
      ok: false,
      reason: 'restricted',
    });
    expect(feedEligibility({ ...base, dateOfBirth: null }, today)).toEqual({
      ok: false,
      reason: 'age_unknown',
    });
    expect(feedEligibility({ ...base, dateOfBirth: new Date('2010-01-01Z') }, today)).toEqual({
      ok: false,
      reason: 'under_18',
    });
    expect(feedEligibility({ ...base, dateOfBirth: new Date('2008-12-11Z') }, today)).toEqual({
      ok: true,
    });
    expect(feedEligibility({ ...base, dateOfBirth: new Date('2008-12-12Z') }, today)).toEqual({
      ok: false,
      reason: 'under_18',
    });
  });
});

describe('tags', () => {
  it('extracts, lowercases, dedupes and caps at 5', () => {
    expect(extractTags('Leg day #LegDay #gym #gym #fitness')).toEqual(['legday', 'gym', 'fitness']);
    expect(extractTags('#a1 #b2 #c3 #d4 #e5 #f6 #g7')).toEqual(['a1', 'b2', 'c3', 'd4', 'e5']);
  });
  it('ignores numeric-only, too short and keeps Hindi', () => {
    expect(extractTags('post #1 #123 #a #ok')).toEqual(['ok']);
    expect(extractTags('सुबह #कसरत #जिम')).toEqual(['कसरत', 'जिम']);
  });
  it('normalizes the filter the same way', () => {
    expect(normalizeTag('#GYM')).toBe('gym');
    expect(normalizeTag('12')).toBeNull();
    expect(normalizeTag('a')).toBeNull();
    expect(normalizeTag('a b')).toBeNull();
  });
});

describe('validateCaption', () => {
  it('trims, limits and filters contact info', () => {
    expect(validateCaption('  hello  ', 500)).toEqual({ ok: true, text: 'hello' });
    expect(validateCaption('x'.repeat(501), 500)).toEqual({ ok: false, code: 'caption_too_long' });
    for (const bad of ['call 9876543210', 'me@x.com', 'see https://x.io', 'wa.me/123']) {
      expect(validateCaption(bad, 500)).toEqual({ ok: false, code: 'caption_contact_info' });
    }
  });
});

describe('validateText', () => {
  it('rejects empty text unless allowed, with the chosen prefix', () => {
    expect(validateText('   ', 500, { allowEmpty: false, code: 'comment' })).toEqual({
      ok: false,
      code: 'comment_empty',
    });
    expect(validateText('   ', 500, { allowEmpty: true, code: 'caption' })).toEqual({
      ok: true,
      text: '',
    });
  });
  it('limits length and filters contact info for comments', () => {
    const o = { allowEmpty: false, code: 'comment' } as const;
    expect(validateText('x'.repeat(501), 500, o)).toEqual({ ok: false, code: 'comment_too_long' });
    expect(validateText('call 9876543210', 500, o)).toEqual({
      ok: false,
      code: 'comment_contact_info',
    });
    expect(validateText(' nice one ', 500, o)).toEqual({ ok: true, text: 'nice one' });
  });
});

describe('cursor', () => {
  const id = 'a'.repeat(24);
  it('round-trips and rejects garbage', () => {
    const c = { createdAt: new Date('2026-12-01T10:00:00.123Z'), id };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(decodeCursor('nope')).toBeNull();
    expect(decodeCursor(Buffer.from('{"t":1,"i":"x"}').toString('base64url'))).toBeNull();
    expect(decodeCursor(Buffer.from('[]').toString('base64url'))).toBeNull();
  });
  it('filter breaks timestamp ties on id', () => {
    const c = { createdAt: new Date(5), id };
    expect(cursorFilter(c)).toEqual({
      $or: [{ createdAt: { $lt: new Date(5) } }, { createdAt: new Date(5), _id: { $lt: id } }],
    });
  });
});

describe('hiddenAuthorIds', () => {
  it('hides blocks in both directions, suspended and restricted, never me', () => {
    const out = hiddenAuthorIds({
      meId: 'me',
      blocks: [
        { blockerId: 'me', blockedId: 'a' },
        { blockerId: 'b', blockedId: 'me' },
        { blockerId: 'x', blockedId: 'y' },
      ],
      suspendedIds: ['c', 'me'],
      restrictedIds: ['d'],
    });
    expect([...out].sort()).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('groupStories', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  const s = (id: string, authorId: string, min: number, extra: object = {}) => ({
    id,
    authorId,
    createdAt: new Date(now.getTime() - min * 60000),
    expiresAt: new Date(now.getTime() + (1440 - min) * 60000),
    isChallenge: false,
    pinned: false,
    ...extra,
  });
  it('orders challenge, mine, then newest; stories oldest first', () => {
    const groups = groupStories(
      [
        s('1', 'a', 5),
        s('2', 'b', 1),
        s('3', 'me', 600),
        s('4', 'a', 50),
        s('5', 'owner', 900, { isChallenge: true, pinned: true }),
      ],
      'me',
      now,
    );
    expect(groups.map((g) => g.authorId)).toEqual(['owner', 'me', 'b', 'a']);
    expect(groups[3]?.stories.map((x) => x.id)).toEqual(['4', '1']);
    expect(groups[0]?.isChallenge).toBe(true);
  });
  it('drops a story exactly at expiry but keeps it 1 ms before', () => {
    const exp = new Date('2026-12-11T12:00:00Z');
    const mk = (e: Date) => ({ ...s('1', 'a', 5), expiresAt: e });
    expect(groupStories([mk(new Date(exp.getTime() + 1))], 'me', exp)).toHaveLength(1);
    expect(groupStories([mk(exp)], 'me', exp)).toHaveLength(0);
  });
  it('puts seen groups after unseen ones; the pinned challenge and mine stay first', () => {
    const groups = groupStories(
      [
        s('1', 'a', 5),
        s('2', 'b', 50),
        s('3', 'me', 600),
        s('4', 'owner', 900, { isChallenge: true, pinned: true }),
        s('5', 'c', 1),
      ],
      'me',
      now,
      new Set(['1', '4', '3']),
    );
    expect(groups.map((g) => g.authorId)).toEqual(['owner', 'me', 'c', 'b', 'a']);
    expect(groups.map((g) => g.allSeen)).toEqual([true, true, false, false, true]);
  });
  it('only marks a group seen when every story is seen', () => {
    const groups = groupStories([s('1', 'a', 5), s('2', 'a', 4)], 'me', now, new Set(['1']));
    expect(groups[0]?.allSeen).toBe(false);
  });
  it('is stable on equal timestamps', () => {
    const groups = groupStories([s('1', 'b', 5), s('2', 'a', 5)], 'me', now);
    expect(groups.map((g) => g.authorId)).toEqual(['a', 'b']);
  });
});

describe('likeTransition', () => {
  it('is idempotent', () => {
    expect(likeTransition(false, true)).toBe('insert');
    expect(likeTransition(true, true)).toBe('noop');
    expect(likeTransition(true, false)).toBe('delete');
    expect(likeTransition(false, false)).toBe('noop');
  });
});
