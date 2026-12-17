import { Types } from 'mongoose';

/** Deterministic ObjectIds so fixtures reference each other and reseeds are stable. */
export const KIND = {
  user: 1,
  shiftType: 2,
  coverRule: 3,
  roster: 4,
  buddyProfile: 5,
  block: 6,
  channel: 7,
  post: 8,
  story: 9,
  report: 10,
  media: 11,
  comment: 12,
  checkIn: 13,
  event: 14,
  meal: 15,
  inquiry: 16,
  mode: 17,
  plan: 18,
  batch: 19,
  offer: 20,
  membership: 21,
  payment: 22,
  expense: 23,
  assignment: 24,
  kpiTarget: 25,
  staffTarget: 26,
  task: 27,
  measurement: 28,
  renewalReminder: 29,
  notification: 30,
} as const;

export function oid(kind: number, n: number): Types.ObjectId {
  return Types.ObjectId.createFromHexString(
    kind.toString(16).padStart(4, '0') + n.toString(16).padStart(20, '0'),
  );
}
