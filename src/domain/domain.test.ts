import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from './settings';
import { NOTIFICATION_EVENT_TYPES } from './notifications';
import { renderPushText } from './notifications/render';

describe('domain constants', () => {
  it('default cover is 3 weekdays and 2 on Sunday', () => {
    expect(DEFAULT_SETTINGS.coverRequired).toEqual({ WEEKDAY: 3, SUNDAY: 2 });
    expect(DEFAULT_SETTINGS.graceMinutes).toBe(0);
  });

  it('lists the eleven original notification events, then level-up, absence and badge alerts', () => {
    expect(NOTIFICATION_EVENT_TYPES).toHaveLength(15);
    expect(NOTIFICATION_EVENT_TYPES).toEqual(
      expect.arrayContaining(['level_up', 'absence_member', 'absence_client', 'badge_earned']),
    );
  });
});

describe('renderPushText for comments and moderation', () => {
  const comment = { postId: 'p1', commentId: 'c1', memberId: 'm', firstName: 'Kabir' };
  it('renders a comment and a reply with a deep link and a per-post tag', () => {
    expect(renderPushText('comment_on_post', { ...comment, kind: 'comment' })).toMatchObject({
      body: 'Kabir commented on your post',
      url: '/member/feed/posts/p1?comments=1&focus=c1',
      tag: 'comment-p1',
    });
    expect(renderPushText('comment_on_post', { ...comment, kind: 'reply' }).body).toBe(
      'Kabir replied to your comment',
    );
  });
  it('renders moderation without naming anyone', () => {
    const out = renderPushText('content_moderated', {
      targetType: 'story',
      targetId: 's1',
      postId: null,
      action: 'hidden',
    });
    expect(out.body).toBe('Your story was removed for breaking the community guidelines');
    expect(out).toMatchObject({ url: '/member/feed', tag: 'moderated-s1' });
  });
});

describe('renderPushText for renewal reminders (FIN-11)', () => {
  const p = (stage: string) => ({
    membershipId: 'm1',
    stage,
    endDate: '2026-12-20',
    planName: 'Gym 3 months',
  });
  it('words each stage, links to the Membership page and has a per-stage tag', () => {
    expect(renderPushText('renewal_reminder', p('d7'))).toEqual({
      title: 'Membership ends in 7 days',
      body: 'Gym 3 months ends on Sun 20 Dec. Renew at the front desk.',
      url: '/member/membership',
      tag: 'renewal-m1-d7',
    });
    expect(renderPushText('renewal_reminder', p('d3')).title).toBe('Membership ends in 3 days');
    expect(renderPushText('renewal_reminder', p('d0')).body).toContain('ends today');
    expect(renderPushText('renewal_reminder', p('overdue'))).toMatchObject({
      title: 'Membership has ended',
      tag: 'renewal-m1-overdue',
    });
  });
  it('never mentions money', () => {
    for (const stage of ['d7', 'd3', 'd0', 'overdue']) {
      const t = renderPushText('renewal_reminder', p(stage));
      expect(`${t.title} ${t.body}`).not.toMatch(/₹|rs\.?\s?\d|paise|balance|due amount/i);
    }
  });
});
