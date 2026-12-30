import { createHmac, timingSafeEqual } from 'node:crypto';
import { metaError } from './client';

export interface StatusEvent {
  id: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  error: string | null;
}

const STATUSES: readonly string[] = ['sent', 'delivered', 'read', 'failed'];

/** `X-Hub-Signature-256` is `sha256=<hex HMAC of the raw body with the app secret>`. */
export function verifySignature(secret: string, raw: Buffer, header: unknown): boolean {
  if (typeof header !== 'string') return false;
  const want = Buffer.from(`sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`);
  const got = Buffer.from(header);
  return got.length === want.length && timingSafeEqual(got, want);
}

const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'object' && x !== null) : [];

/**
 * The delivery statuses for our phone number. Only id, status and error are kept, so the recipient's
 * number (`recipient_id`) and inbound messages never leave this function. Anything else is ignored.
 */
export function parseStatusEvents(raw: Buffer, phoneNumberId: string): StatusEvent[] {
  let body: unknown;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return [];
  }
  const events: StatusEvent[] = [];
  for (const entry of list((body as { entry?: unknown } | null)?.entry)) {
    for (const change of list(entry.changes)) {
      const value = change.value as
        { metadata?: { phone_number_id?: unknown }; statuses?: unknown } | undefined;
      if (value?.metadata?.phone_number_id !== phoneNumberId) continue;
      for (const s of list(value.statuses)) {
        if (typeof s.id !== 'string' || !STATUSES.includes(s.status as string)) continue;
        const e = list(s.errors)[0];
        events.push({
          id: s.id,
          status: s.status as StatusEvent['status'],
          error: e ? metaError(e.code, e.title ?? e.message) : null,
        });
      }
    }
  }
  return events;
}
