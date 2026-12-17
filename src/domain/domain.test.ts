import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from './settings';
import { NOTIFICATION_EVENT_TYPES } from './notifications';
import { renderPushText } from './notifications/render';

describe('domain constants', () => {
  it('default cover is 3 weekdays and 2 on Sunday', () => {
    expect(DEFAULT_SETTINGS.coverRequired).toEqual({ WEEKDAY: 3, SUNDAY: 2 });
    expect(DEFAULT_SETTINGS.graceMinutes).toBe(0);
  });

  it('lists the eleven notification events', () => {
    expect(NOTIFICATION_EVENT_TYPES).toHaveLength(11);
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
