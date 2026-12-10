export const AUDIT_ACTIONS = [
  'roster.entry.update',
  'shift_type.update',
  'settings.update',
  'request.approve',
  'request.decline',
  'post.hide',
  'post.delete',
  'user.suspend',
  'user.activate',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
