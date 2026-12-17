/** Case-insensitive uniqueness key for names: trimmed and lower-cased. */
export const nameKeyOf = (name: string): string => name.trim().toLowerCase();
