import { createHmac, timingSafeEqual } from 'node:crypto';

const PREFIX = 'BOSS1';
const SIG_LENGTH = 22;

const sign = (secret: string, locationId: string) =>
  createHmac('sha256', secret)
    .update(`${PREFIX}.${locationId}`)
    .digest('base64url')
    .slice(0, SIG_LENGTH);

/** Static check-in QR: BOSS1.<locationId>.<signature>. Anyone with a photo of it can scan (see the sprint 2 plan). */
export const makeQrPayload = (secret: string, locationId: string) =>
  `${PREFIX}.${locationId}.${sign(secret, locationId)}`;

export function verifyQrPayload(secret: string, locationId: string, payload: string): boolean {
  const parts = payload.trim().split('.');
  if (parts.length !== 3 || parts[0] !== PREFIX || parts[1] !== locationId) return false;
  const given = Buffer.from(parts[2]!);
  const expected = Buffer.from(sign(secret, locationId));
  return given.length === expected.length && timingSafeEqual(given, expected);
}
