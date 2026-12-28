import { looksLikePhone } from '../safety/contact-filter';

/**
 * 'BOSS/MAIN/2026-27/000123', one series per gym and financial year (docs/multi-gym-plan.md, MG-08).
 * With no gym code (a database from before multiple gyms) the old 'BOSS/2026-27/000123'; receipts
 * already issued keep the number they were given.
 */
export const formatReceiptNo = (fy: string, seq: number, gymCode?: string | null): string =>
  `BOSS/${gymCode ? `${gymCode}/` : ''}${fy}/${String(seq).padStart(6, '0')}`;

/** The counter document id for a gym's financial year ('receipt:<fy>' before multiple gyms). */
export const receiptCounterId = (fy: string, gymCode?: string | null): string =>
  gymCode ? `receipt:${gymCode}:${fy}` : `receipt:${fy}`;

const REFERENCE_CHARS = /^[A-Za-z0-9][A-Za-z0-9 ._/-]*$/;

/**
 * A payment reference is a transaction id (UTR) or the last 4 digits. A UPI handle (has '@') or a
 * mobile number would put personal data in the ledger, so both are refused.
 */
export function referenceAllowed(ref: string): boolean {
  if (!REFERENCE_CHARS.test(ref) || ref.includes('@')) return false;
  return !looksLikePhone(ref) && !looksLikePhone(ref.replace(/[\s.-]/g, ''));
}
