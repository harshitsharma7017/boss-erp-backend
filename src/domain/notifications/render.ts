import type {
  AbsenceClientPayload,
  AbsenceMemberPayload,
  BadgeEarnedPayload,
  BadgeId,
  BookingPayload,
  BookingReminderPayload,
  BuddyInvitePayload,
  BuddyMatchPayload,
  CommentOnPostPayload,
  ContentModeratedPayload,
  LevelUpPayload,
  RenewalReminderPayload,
  RequestDecisionPayload,
  ShiftChangedPayload,
} from '../../contract';

import { formatSlot12h } from '../buddy/slots';

/** Push text names for the badges; the app shows its own translated names. */
const BADGE_NAMES: Record<BadgeId, string> = {
  first_visit: 'First visit',
  visits_10: '10 visits',
  visits_50: '50 visits',
  hundred: '100 check-ins',
  streak21: '21-day streak',
  early: 'Early bird',
  diet_week: 'Diet week',
  protein: 'Protein pro',
  tracker_4w: '4-week tracker',
  down_2kg: '2 kg down',
};

export interface PushText {
  title: string;
  body: string;
  /** Where a tap should take the user. */
  url: string;
  tag: string;
}

const dayLabel = (date: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(`${date}T00:00:00Z`));

const REQUEST_LABEL = { swap: 'swap', day_off: 'day-off' } as const;

/** English push text. The in-app list is rendered from i18n on the client. */
export function renderPushText(type: string, payload: unknown): PushText {
  if (type === 'shift_changed') {
    const p = payload as ShiftChangedPayload;
    const what =
      p.shiftCode === null
        ? 'unassigned'
        : p.shiftCode === 'OFF'
          ? 'Off'
          : p.segments.map((s) => `${s.start}-${s.end}`).join(', ') || p.shiftCode;
    return {
      title: 'Your shift changed',
      body: `${dayLabel(p.date)}: ${what}`,
      url: '/trainer/roster',
      tag: `shift-${p.date}`,
    };
  }
  if (type === 'request_approved' || type === 'request_declined') {
    const p = payload as RequestDecisionPayload;
    const verdict = type === 'request_approved' ? 'approved' : 'declined';
    return {
      title: `Request ${verdict}`,
      body:
        `Your ${REQUEST_LABEL[p.requestType]} request for ${dayLabel(p.date)} was ${verdict}.` +
        (p.note ? ` ${p.note}` : ''),
      url: '/trainer/requests',
      tag: `request-${p.requestId}`,
    };
  }
  if (type === 'buddy_invite') {
    const p = payload as BuddyInvitePayload;
    return {
      title: 'New training invite',
      body: `${p.firstName} wants to train with you.`,
      url: '/member/buddy/invites',
      tag: `invite-${p.inviteId}`,
    };
  }
  if (type === 'buddy_match') {
    const p = payload as BuddyMatchPayload;
    return {
      title: "It's a match",
      body: `You and ${p.firstName} can now book a session.`,
      url: `/member/buddy/matches/${p.matchId}`,
      tag: `match-${p.matchId}`,
    };
  }
  if (type === 'booking_created' || type === 'booking_cancelled') {
    const p = payload as BookingPayload;
    const when = `${dayLabel(p.date)}, ${formatSlot12h(p.startTime)}`;
    return type === 'booking_created'
      ? {
          title: 'Session booked',
          body: `${p.firstName} booked ${when} for you both.`,
          url: '/member/book',
          tag: `booking-${p.bookingId}`,
        }
      : {
          title: 'Session cancelled',
          body: `Your session on ${when} was cancelled.`,
          url: '/member/book',
          tag: `booking-${p.bookingId}`,
        };
  }
  if (type === 'booking_reminder') {
    const p = payload as BookingReminderPayload;
    return {
      title: p.kind === '2h' ? 'Training in 2 hours' : 'Training in 15 minutes',
      body: `With ${p.firstName} at ${formatSlot12h(p.startTime)}.`,
      url: '/member/book',
      tag: `booking-${p.bookingId}-${p.kind}`,
    };
  }
  if (type === 'comment_on_post') {
    const p = payload as CommentOnPostPayload;
    return {
      title: 'New comment',
      body:
        p.kind === 'reply'
          ? `${p.firstName} replied to your comment`
          : `${p.firstName} commented on your post`,
      url: `/member/feed/posts/${p.postId}?comments=1&focus=${p.commentId}`,
      tag: `comment-${p.postId}`,
    };
  }
  if (type === 'content_moderated') {
    const p = payload as ContentModeratedPayload;
    return {
      title: 'Content removed',
      body: `Your ${p.targetType} was removed for breaking the community guidelines`,
      url: '/member/feed',
      tag: `moderated-${p.targetId}`,
    };
  }
  if (type === 'renewal_reminder') {
    const p = payload as RenewalReminderPayload;
    const when = dayLabel(p.endDate);
    const text: Record<RenewalReminderPayload['stage'], { title: string; body: string }> = {
      d7: {
        title: 'Membership ends in 7 days',
        body: `${p.planName} ends on ${when}. Renew at the front desk.`,
      },
      d3: {
        title: 'Membership ends in 3 days',
        body: `${p.planName} ends on ${when}. Renew at the front desk.`,
      },
      d0: {
        title: 'Membership ends today',
        body: `${p.planName} ends today. Renew at the front desk to keep training.`,
      },
      overdue: {
        title: 'Membership has ended',
        body: `${p.planName} ended on ${when}. Renew at the front desk to keep training.`,
      },
    };
    const { title, body } = text[p.stage];
    return { title, body, url: '/member/membership', tag: `renewal-${p.membershipId}-${p.stage}` };
  }
  if (type === 'absence_member') {
    const p = payload as AbsenceMemberPayload;
    return {
      title: 'We missed you',
      body: `${p.daysAway} days since your last visit. See you today?`,
      url: '/member/home',
      tag: 'absence-member',
    };
  }
  if (type === 'absence_client') {
    const p = payload as AbsenceClientPayload;
    return {
      title: 'Client away',
      body: `${p.firstName} has not checked in for ${p.daysAway} days`,
      url: '/trainer',
      tag: `absence-${p.memberId}`,
    };
  }
  if (type === 'level_up') {
    const p = payload as LevelUpPayload;
    return {
      title: 'Level up',
      body: `You reached Level ${p.level}`,
      url: '/member/levels',
      tag: `level-${p.level}`,
    };
  }
  if (type === 'badge_earned') {
    const p = payload as BadgeEarnedPayload;
    return {
      title: 'New badge',
      body: `You earned ${BADGE_NAMES[p.badgeId] ?? 'a badge'}`,
      url: '/member/progress',
      tag: `badge-${p.badgeId}`,
    };
  }
  return { title: 'BOSS Fitness', body: 'You have a new notification.', url: '/', tag: type };
}
