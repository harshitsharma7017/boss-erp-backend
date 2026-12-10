export const NOTIFICATION_EVENT_TYPES = [
  'shift_changed',
  'request_approved',
  'request_declined',
  'buddy_invite',
  'buddy_match',
  'booking_reminder',
  'comment_on_post',
] as const;
export type NotificationEventType = (typeof NOTIFICATION_EVENT_TYPES)[number];
