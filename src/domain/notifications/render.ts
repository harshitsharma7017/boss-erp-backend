import type {
  BuddyInvitePayload,
  BuddyMatchPayload,
  RequestDecisionPayload,
  ShiftChangedPayload,
} from '../../contract';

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
  return { title: 'BOSS Fitness', body: 'You have a new notification.', url: '/', tag: type };
}
