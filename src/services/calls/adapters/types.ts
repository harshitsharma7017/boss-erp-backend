import type { IncomingHttpHeaders } from 'node:http';
import type { CallWebhookEvent } from '../../../contract';

/**
 * One call provider. The server only receives signed events from it: it never places or answers
 * calls, and no module here makes an outgoing request. A real provider (Exotel, Twilio, Vapi and
 * others) is one more adapter file and one more value in `CALL_PROVIDERS`.
 */
export interface CallProviderAdapter {
  name: 'generic';
  /** True when the signature and timestamp are valid for this exact raw body. Never throws. */
  verify(headers: IncomingHttpHeaders, rawBody: Buffer, secret: string, now: Date): boolean;
  /** The provider-neutral event; throws when the body is not one. Its message must stay generic. */
  parse(rawBody: Buffer): CallWebhookEvent;
}
