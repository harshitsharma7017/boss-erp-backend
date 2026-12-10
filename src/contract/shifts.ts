export const SHIFT_CODES = ['MORNING', 'EVENING', 'SPLIT', 'OFF'] as const;
export type ShiftCode = (typeof SHIFT_CODES)[number];

/** Times are "HH:mm" in Asia/Kolkata. */
export interface Segment {
  start: string;
  end: string;
}

/** Decision 1: Split is 8 h; first segment counts for Morning, second for Evening. */
export const DEFAULT_SHIFT_SEGMENTS: Record<ShiftCode, Segment[]> = {
  MORNING: [{ start: '06:00', end: '12:00' }],
  EVENING: [{ start: '16:00', end: '22:00' }],
  SPLIT: [
    { start: '06:00', end: '10:00' },
    { start: '17:00', end: '21:00' },
  ],
  OFF: [],
};

export const SHIFT_NAMES: Record<ShiftCode, string> = {
  MORNING: 'Morning',
  EVENING: 'Evening',
  SPLIT: 'Split',
  OFF: 'Off',
};
