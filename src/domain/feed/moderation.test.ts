import { describe, expect, it } from 'vitest';
import { contentTransition, evidenceRetainUntil, reasonsFor, reviewOutcome } from './moderation';

describe('contentTransition', () => {
  it('hides, unhides and deletes', () => {
    expect(contentTransition('published', 'hide')).toBe('hidden');
    expect(contentTransition('hidden', 'unhide')).toBe('published');
    for (const s of ['published', 'hidden', 'removed'] as const) {
      expect(contentTransition(s, 'delete')).toBe('deleted');
    }
  });
  it('is idempotent where nothing changes', () => {
    expect(contentTransition('hidden', 'hide')).toBe('noop');
    expect(contentTransition('published', 'unhide')).toBe('noop');
    expect(contentTransition('removed', 'hide')).toBe('noop');
    expect(contentTransition('deleted', 'delete')).toBe('noop');
  });
  it('treats deleted as terminal', () => {
    expect(contentTransition('deleted', 'hide')).toEqual({ error: 'content_deleted' });
    expect(contentTransition('deleted', 'unhide')).toEqual({ error: 'content_deleted' });
  });
});

describe('reviewOutcome', () => {
  const post = { targetType: 'post', outcome: 'actioned' } as const;
  it('picks the most severe action as the summary', () => {
    expect(reviewOutcome({ ...post, contentAction: 'delete', restrictFeed: true })).toEqual({
      ok: true,
      actions: ['content_deleted', 'feed_restricted'],
      summary: 'content_deleted',
    });
    expect(reviewOutcome({ ...post, contentAction: 'hide', restrictFeed: true })).toEqual({
      ok: true,
      actions: ['feed_restricted', 'content_hidden'],
      summary: 'feed_restricted',
    });
    expect(reviewOutcome({ ...post, contentAction: 'hide' })).toMatchObject({
      summary: 'content_hidden',
    });
  });
  it('records none for an action with no effect, and nothing for a dismissal', () => {
    expect(reviewOutcome(post)).toEqual({ ok: true, actions: ['none'], summary: 'none' });
    expect(reviewOutcome({ ...post, outcome: 'dismissed' })).toEqual({
      ok: true,
      actions: [],
      summary: 'none',
    });
  });
  it('keeps the member path', () => {
    expect(
      reviewOutcome({ targetType: 'member', outcome: 'actioned', restrictBuddy: true }),
    ).toEqual({ ok: true, actions: ['buddy_restricted'], summary: 'buddy_restricted' });
  });
  it('rejects mismatched options', () => {
    const bad = { ok: false, code: 'validation_error' };
    expect(reviewOutcome({ ...post, restrictBuddy: true })).toEqual(bad);
    expect(
      reviewOutcome({ targetType: 'member', outcome: 'actioned', contentAction: 'hide' }),
    ).toEqual(bad);
  });
});

describe('evidence and reasons', () => {
  it('retains for 180 days', () => {
    const at = new Date('2026-01-01T00:00:00Z');
    expect(evidenceRetainUntil(at).toISOString()).toBe('2026-06-30T00:00:00.000Z');
  });
  it('excludes fake_profile for content', () => {
    expect(reasonsFor('member')).toContain('fake_profile');
    for (const t of ['post', 'story', 'comment'] as const) {
      expect(reasonsFor(t)).not.toContain('fake_profile');
    }
  });
});
