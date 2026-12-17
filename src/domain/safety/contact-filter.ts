const PHONE_LIKE = /(?<![\w+])(\+?91[\s-]?)?[6-9]\d{9}(?!\w)/;
const DIGIT_RUN = /\d(?:[\s.-]*\d){6,}/;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const LINK = /https?:\/\/|www\./i;
const MESSENGER = /\b(wa\.me|t\.me)\b/i;

/** True when free text carries a phone number, email, link or messenger handle. */
export function containsContactInfo(text: string): boolean {
  return (
    DIGIT_RUN.test(text) ||
    PHONE_LIKE.test(text) ||
    EMAIL.test(text) ||
    LINK.test(text) ||
    MESSENGER.test(text)
  );
}

/** True when the text carries an Indian mobile number (10 digits starting 6-9, optional +91). */
export function looksLikePhone(text: string): boolean {
  return PHONE_LIKE.test(text);
}
