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
  { ok: true } | { ok: false; reason: 'invalid' | 'expired' | 'trainer_qr' | 'member_pass' };

export function verifyDeskQr(
  secret: string,
  locationId: string,
  payload: string,
  now: Date,
): DeskQrCheck {
  // A genuine trainer code (static or rotating) or member pass is named, so the app can say where to scan.
  if (verifyQrPayload(secret, locationId, payload)) return { ok: false, reason: 'trainer_qr' };
  if (isSignedStaffQr(secret, locationId, payload)) return { ok: false, reason: 'trainer_qr' };
  if (isSignedMemberPass(secret, locationId, payload)) return { ok: false, reason: 'member_pass' };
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

/** Next step number from a decimal string, or null. */
const parseStep = (s: string | undefined): number | null =>
  s !== undefined && /^\d{1,12}$/.test(s) ? Number(s) : null;

const sameSig = (given: string, expected: string): boolean => {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** `ok` when the step is the current or the previous one; `expired` when older; never from the future. */
function stepState(step: number, now: Date): 'ok' | 'expired' | 'invalid' {
  const current = stepAt(now);
  if (step > current) return 'invalid';
  return current - step >= DESK_QR_ACCEPT_STEPS ? 'expired' : 'ok';
}

const STAFF_PREFIX = 'BOSS3';
/** Its own key: a rotating trainer code can never pass as a member check-in code, a member pass or the static code. */
const staffKey = (secret: string) =>
  createHmac('sha256', secret).update('trainer-attendance-v1').digest();
const staffSign = (secret: string, locationId: string, step: number) =>
  createHmac('sha256', staffKey(secret))
    .update(`${STAFF_PREFIX}.${locationId}.${step}`)
    .digest('base64url')
    .slice(0, SIG_LENGTH);

/** Rotating trainer attendance code for the kiosk: BOSS3.<locationId>.<step>.<signature>. */
export function makeStaffQr(secret: string, locationId: string, now: Date) {
  const step = stepAt(now);
  return {
    payload: `${STAFF_PREFIX}.${locationId}.${step}.${staffSign(secret, locationId, step)}`,
    expiresAt: new Date((step + DESK_QR_ACCEPT_STEPS) * DESK_QR_STEP_SECONDS * 1000),
  };
}

type Rotating = { ok: true } | { ok: false; reason: 'invalid' | 'expired' };

export function verifyStaffQr(
  secret: string,
  locationId: string,
  payload: string,
  now: Date,
): Rotating {
  const parts = payload.trim().split('.');
  const step = parseStep(parts[2]);
  if (parts.length !== 4 || parts[0] !== STAFF_PREFIX || parts[1] !== locationId || step === null) {
    return { ok: false, reason: 'invalid' };
  }
  if (!sameSig(parts[3]!, staffSign(secret, locationId, step))) {
    return { ok: false, reason: 'invalid' };
  }
  const state = stepState(step, now);
  return state === 'ok' ? { ok: true } : { ok: false, reason: state };
}

/** True for a correctly signed BOSS3, whatever its age: used only to give a helpful error elsewhere. */
function isSignedStaffQr(secret: string, locationId: string, payload: string): boolean {
  const parts = payload.trim().split('.');
  const step = parseStep(parts[2]);
  return (
    parts.length === 4 &&
    parts[0] === STAFF_PREFIX &&
    parts[1] === locationId &&
    step !== null &&
    sameSig(parts[3]!, staffSign(secret, locationId, step))
  );
}

const PASS_PREFIX = 'BOSS4';
const PASS_REF = /^[A-Za-z0-9_-]{16}$/;
/** Its own key, so a member pass is never taken for a check-in code or a trainer code. */
const passKey = (secret: string) => createHmac('sha256', secret).update('member-pass-v1').digest();
const passSign = (secret: string, locationId: string, passRef: string, step: number) =>
  createHmac('sha256', passKey(secret))
    .update(`${PASS_PREFIX}.${locationId}.${passRef}.${step}`)
    .digest('base64url')
    .slice(0, SIG_LENGTH);

/**
 * Member entry pass: BOSS4.<locationId>.<passRef>.<step>.<signature>. `passRef` is a random value that
 * holds no personal data; the code changes every 30 s and is accepted for at most 60 s.
 */
export function makeMemberPass(secret: string, locationId: string, passRef: string, now: Date) {
  const step = stepAt(now);
  return {
    payload: `${PASS_PREFIX}.${locationId}.${passRef}.${step}.${passSign(secret, locationId, passRef, step)}`,
    expiresAt: new Date((step + DESK_QR_ACCEPT_STEPS) * DESK_QR_STEP_SECONDS * 1000),
  };
}

export type MemberPassCheck =
  { ok: true; passRef: string } | { ok: false; reason: 'invalid' | 'expired' };

export function verifyMemberPass(
  secret: string,
  locationId: string,
  payload: string,
  now: Date,
): MemberPassCheck {
  const parts = payload.trim().split('.');
  const step = parseStep(parts[3]);
  const passRef = parts[2];
  if (
    parts.length !== 5 ||
    parts[0] !== PASS_PREFIX ||
    parts[1] !== locationId ||
    step === null ||
    passRef === undefined ||
    !PASS_REF.test(passRef)
  ) {
    return { ok: false, reason: 'invalid' };
  }
  if (!sameSig(parts[4]!, passSign(secret, locationId, passRef, step))) {
    return { ok: false, reason: 'invalid' };
  }
  const state = stepState(step, now);
  return state === 'ok' ? { ok: true, passRef } : { ok: false, reason: state };
}

function isSignedMemberPass(secret: string, locationId: string, payload: string): boolean {
  const parts = payload.trim().split('.');
  const step = parseStep(parts[3]);
  return (
    parts.length === 5 &&
    parts[0] === PASS_PREFIX &&
    parts[1] === locationId &&
    step !== null &&
    PASS_REF.test(parts[2] ?? '') &&
    sameSig(parts[4]!, passSign(secret, locationId, parts[2]!, step))
  );
}
