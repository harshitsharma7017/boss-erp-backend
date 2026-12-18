import { createHmac } from 'node:crypto';

/**
 * The key for the lead suppression list, derived from `SCAN_QR_SECRET` the way the member check-in
 * key is (`deskKey` in `lib/qr.ts`): key = HMAC-SHA256(SCAN_QR_SECRET, 'lead-suppression-v1'). Its own
 * label, so it never equals a QR key. No new environment variable.
 *
 * Rotating `SCAN_QR_SECRET` changes this key, so every digest already stored stops matching: people
 * erased or purged before the rotation could be imported again from an old Meta export. Rotate it
 * only together with a decision on that (the list cannot be re-keyed: it holds no clear values).
 */
export const leadSuppressionKey = (secret: string): Buffer =>
  createHmac('sha256', secret).update('lead-suppression-v1').digest();

/**
 * A keyed digest (hex) of a normalised mobile (`+91…`) or a Meta lead id. The kind is part of the
 * input, so a lead id can never match a mobile. Never log or return a digest.
 */
export const suppressionDigest = (key: Buffer, kind: 'phone' | 'lead', value: string): string =>
  createHmac('sha256', key).update(`${kind}:${value}`).digest('hex');
