export interface Cursor {
  createdAt: Date;
  id: string;
}

export function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify({ t: c.createdAt.getTime(), i: c.id })).toString('base64url');
}

export function decodeCursor(s: string): Cursor | null {
  try {
    const v = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as unknown;
    if (typeof v !== 'object' || v === null) return null;
    const { t, i } = v as { t?: unknown; i?: unknown };
    if (typeof t !== 'number' || !Number.isFinite(t) || typeof i !== 'string') return null;
    if (!/^[0-9a-f]{24}$/.test(i)) return null;
    const createdAt = new Date(t);
    if (Number.isNaN(createdAt.getTime())) return null;
    return { createdAt, id: i };
  } catch {
    return null;
  }
}

/** Plain-data filter for "older than the cursor" under a (createdAt desc, _id desc) sort. */
export function cursorFilter(c: Cursor): {
  $or: [{ createdAt: { $lt: Date } }, { createdAt: Date; _id: { $lt: string } }];
} {
  return {
    $or: [{ createdAt: { $lt: c.createdAt } }, { createdAt: c.createdAt, _id: { $lt: c.id } }],
  };
}
