import { createHmac, timingSafeEqual } from 'node:crypto';

/** Seconds a form must be open before it can be sent, and how long its token lives. */
export const FORM_MIN_SUBMIT_SECONDS = 3;
export const FORM_EXPIRES_SECONDS = 7200;
/** Allowed clock difference between API instances, in milliseconds. */
const SKEW_MS = 5000;

const formKey = (secret: string): Buffer =>
  createHmac('sha256', secret).update('public-form-v1').digest();

/** The key for the per-mobile daily counter. Its own label, so it never equals another key. */
export const publicLimitKey = (secret: string): Buffer =>
  createHmac('sha256', secret).update('public-limit-v1').digest();

const sign = (secret: string, issuedMs: number) =>
  createHmac('sha256', formKey(secret)).update(`v1.${issuedMs}`).digest('base64url').slice(0, 22);

/** A stateless form token: `v1.<issuedMs>.<sig22>`. Holds nothing about the visitor. */
export const makeFormToken = (secret: string, now: Date): string =>
  `v1.${now.getTime()}.${sign(secret, now.getTime())}`;

export type FormTokenCheck = 'ok' | 'bad' | 'too_fast' | 'expired';

/** Checks the signature with a timing-safe compare, then the age. Never throws. */
export function checkFormToken(secret: string, token: string, now: Date): FormTokenCheck {
  const m = /^v1\.(\d{10,15})\.([A-Za-z0-9_-]{22})$/.exec(token);
  if (!m) return 'bad';
  const issued = Number(m[1]);
  const want = Buffer.from(sign(secret, issued));
  const got = Buffer.from(m[2]!);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return 'bad';
  const age = now.getTime() - issued;
  if (age < -SKEW_MS) return 'bad';
  if (age < FORM_MIN_SUBMIT_SECONDS * 1000) return 'too_fast';
  if (age > FORM_EXPIRES_SECONDS * 1000) return 'expired';
  return 'ok';
}

/** `HMAC(key, 'mobile:' + phone) + '|' + istDate`: the id of a per-mobile daily counter. */
export const mobileLimitId = (key: Buffer, phone: string, istDate: string): string =>
  `${createHmac('sha256', key).update(`mobile:${phone}`).digest('hex')}|${istDate}`;
