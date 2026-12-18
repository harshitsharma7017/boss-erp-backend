/**
 * An Indian mobile as +91XXXXXXXXXX, or null. Reads what Meta and spreadsheets produce: `p:+91…`,
 * `+91 98765-43210`, `91…`, `0091…`, `098…`, or the bare 10 digits. Numbers from other countries,
 * landlines (not starting 6 to 9) and anything with letters are null.
 */
export function normaliseIndianMobile(raw: string): string | null {
  let s = raw.trim().replace(/^p:/i, '').trim();
  let international = false;
  if (s.startsWith('+')) {
    international = true;
    s = s.slice(1);
  }
  s = s.replace(/[\s().-]/g, '');
  if (!/^\d+$/.test(s)) return null;
  if (!international && s.startsWith('00')) {
    international = true; // 0091… is +91…
    s = s.slice(2);
  }
  let national: string;
  if (international) {
    if (!(s.startsWith('91') && s.length === 12)) return null;
    national = s.slice(2);
  } else if (s.length === 10) {
    national = s;
  } else if (s.length === 11 && s.startsWith('0')) {
    national = s.slice(1);
  } else if (s.length === 12 && s.startsWith('91')) {
    national = s.slice(2);
  } else {
    return null;
  }
  return /^[6-9]\d{9}$/.test(national) ? `+91${national}` : null;
}
