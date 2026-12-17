import type { NotificationChannel } from '../../domain/notifications';

/**
 * The seam for reminders "by message". No WhatsApp or SMS provider exists (India needs DLT-registered
 * SMS templates or approved WhatsApp templates), so the only implementation is disabled. A provider
 * is added by implementing this interface and returning it from `createMessageChannel`.
 */
export interface MessageChannel extends NotificationChannel {
  name: 'whatsapp' | 'sms';
}

/** Never sends: `enabled()` is false and `send` reports `skipped`, so nothing is recorded as messaged. */
export const disabledMessageChannel: MessageChannel = {
  name: 'whatsapp',
  enabled: () => false,
  send: async () => ({ status: 'skipped' }),
};
