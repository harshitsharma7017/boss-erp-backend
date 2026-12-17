import { looksLikePhone } from '../safety/contact-filter';

/** 'BOSS/2026-27/000123' */
export const formatReceiptNo = (fy: string, seq: number): string =>
  `BOSS/${fy}/${String(seq).padStart(6, '0')}`;

/** The counter document id for a financial year. */
export const receiptCounterId = (fy: string): string => `receipt:${fy}`;

const REFERENCE_CHARS = /^[A-Za-z0-9][A-Za-z0-9 ._/-]*$/;

/**
 * A payment reference is a transaction id (UTR) or the last 4 digits. A UPI handle (has '@') or a
 * mobile number would put personal data in the ledger, so both are refused.
 */
export function referenceAllowed(ref: string): boolean {
  if (!REFERENCE_CHARS.test(ref) || ref.includes('@')) return false;
  return !looksLikePhone(ref) && !looksLikePhone(ref.replace(/[\s.-]/g, ''));
}
