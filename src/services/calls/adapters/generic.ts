import { createHmac, timingSafeEqual } from 'node:crypto';
import { callWebhookEventSchema } from '../../../contract';
import type { CallProviderAdapter } from './types';

/** How far the signed timestamp may be from our clock, in seconds. */
export const CALL_SIGNATURE_TOLERANCE_SECONDS = 300;

const header = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);

/** The signature of a body: hex HMAC-SHA256(secret, `${timestamp}.${rawBody}`). */
export const signGenericCall = (secret: string, timestamp: string, rawBody: Buffer): string =>
  createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(`${timestamp}.`), rawBody]))
    .digest('hex');

export const genericCallAdapter: CallProviderAdapter = {
  name: 'generic',

  verify(headers, rawBody, secret, now) {
    const ts = header(headers['x-boss-timestamp']);
    const sig = header(headers['x-boss-signature']);
    if (!ts || !sig || !/^\d{1,12}$/.test(ts) || !/^[0-9a-f]{64}$/.test(sig)) return false;
    const skew = Math.abs(Math.floor(now.getTime() / 1000) - Number(ts));
    if (skew > CALL_SIGNATURE_TOLERANCE_SECONDS) return false;
    const want = Buffer.from(signGenericCall(secret, ts, rawBody), 'hex');
    return timingSafeEqual(want, Buffer.from(sig, 'hex'));
  },

  parse(rawBody) {
    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new Error('invalid event');
    }
    const parsed = callWebhookEventSchema.safeParse(json);
    if (!parsed.success) throw new Error('invalid event');
    return parsed.data;
  },
};
