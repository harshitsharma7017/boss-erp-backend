/** Shared field shapes for the finance models. Calendar dates are IST "YYYY-MM-DD" strings. */
export const isoDate = { type: String, match: /^\d{4}-\d{2}-\d{2}$/ } as const;
export const requiredDate = { ...isoDate, required: true } as const;
export const nullableDate = { ...isoDate, default: null } as const;
