/** Server-only finance constants. Client-visible bounds live in the contract. */

/** Reminder stages relative to the end date (phase B uses these). */
export const REMINDER_OFFSETS = { d7: -7, d3: -3, d0: 0, overdue: 1 } as const;
export const OVERDUE_REMINDER_MAX_LATE_DAYS = 7;
export const REMINDER_HOURS_IST = [9, 20] as const;

export const SALE_BACKDATE_DAYS = 30;
export const PAYMENT_BACKDATE_DAYS = 30;
/** Furthest start date accepted for a new membership. */
export const START_AHEAD_DAYS = 365;

export { REPORT_MAX_MONTHS } from '../../contract';
export const IMPORT_MAX_ROWS = 500;
export const IMPORT_MAX_BYTES = 1024 * 1024;

export const INSIGHT_TEXT_MAX = 200;
export const INSIGHTS_PER_DAY = 1;
