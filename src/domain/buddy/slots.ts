import { BUDDY_SLOT_TIMES } from '../../contract';

export const isBuddySlot = (t: string): boolean => BUDDY_SLOT_TIMES.includes(t);

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Gap in minutes between two HH:mm slots. */
export const slotDistance = (a: string, b: string): number => Math.abs(toMin(a) - toMin(b));

/** '18:30' to '6:30 PM'. */
export function formatSlot12h(t: string): string {
  const h = Number(t.slice(0, 2));
  const m = t.slice(3, 5);
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h >= 12 ? 'PM' : 'AM'}`;
}
