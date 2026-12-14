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

const DESK_PREFIX = 'BOSS2';
export const DESK_QR_STEP_SECONDS = 30;
/** The current and the previous step are accepted, so a code works for 30 to 60 s. */
export const DESK_QR_ACCEPT_STEPS = 2;
export const DESK_QR_REFRESH_SECONDS = 20;

/** Its own key, so a trainer QR signature can never pass as a member code or the other way round. */
const deskKey = (secret: string) =>
  createHmac('sha256', secret).update('member-check-in-v1').digest();
const deskSign = (secret: string, locationId: string, step: number) =>
  createHmac('sha256', deskKey(secret))
    .update(`${DESK_PREFIX}.${locationId}.${step}`)
    .digest('base64url')
    .slice(0, SIG_LENGTH);
const stepAt = (now: Date) => Math.floor(now.getTime() / 1000 / DESK_QR_STEP_SECONDS);

/** Rotating front-desk code for member check-in: BOSS2.<locationId>.<step>.<signature>. */
export function makeDeskQr(secret: string, locationId: string, now: Date) {
  const step = stepAt(now);
  return {
    payload: `${DESK_PREFIX}.${locationId}.${step}.${deskSign(secret, locationId, step)}`,
    expiresAt: new Date((step + DESK_QR_ACCEPT_STEPS) * DESK_QR_STEP_SECONDS * 1000),
  };
}

export type DeskQrCheck =
  { ok: true } | { ok: false; reason: 'invalid' | 'expired' | 'trainer_qr' };

export function verifyDeskQr(
  secret: string,
  locationId: string,
  payload: string,
  now: Date,
): DeskQrCheck {
  if (verifyQrPayload(secret, locationId, payload)) return { ok: false, reason: 'trainer_qr' };
  const parts = payload.trim().split('.');
  const step = Number(parts[2]);
  if (
    parts.length !== 4 ||
    parts[0] !== DESK_PREFIX ||
    parts[1] !== locationId ||
    !/^\d{1,12}$/.test(parts[2]!)
  ) {
    return { ok: false, reason: 'invalid' };
  }
  const given = Buffer.from(parts[3]!);
  const expected = Buffer.from(deskSign(secret, locationId, step));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, reason: 'invalid' };
  }
  const current = stepAt(now);
  if (step > current) return { ok: false, reason: 'invalid' };
  if (current - step >= DESK_QR_ACCEPT_STEPS) return { ok: false, reason: 'expired' };
  return { ok: true };
}
