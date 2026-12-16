import { purgeAtFor, statusFields } from '../../domain/inquiries/rules';
import { addDays, todayIst } from '../../domain/roster-rules';
import type { InquirySource, InquiryStatus } from '../../contract';
import { KIND, oid } from './ids';
import { byKey } from './users';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Six front-desk inquiries, dated relative to the seed day (IST). Mobiles are clearly fake
 * (+9190001000NN); "Kabir S." deliberately uses seeded member Kabir's mobile so the match banner
 * and Link can be demoed. Due today or earlier: Ananya (today) and Karan (2 days overdue).
 */
export function buildInquiries(now: Date) {
  const today = todayIst(now);
  const day = (offset: number) => new Date(`${addDays(today, offset)}T00:00:00Z`);
  const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
  const staff = (key: string) => byKey(key)._id;

  const inquiry = (
    n: number,
    status: InquiryStatus,
    createdAt: Date,
    fields: { name: string; source: InquirySource } & Record<string, unknown>,
  ) => ({
    _id: oid(KIND.inquiry, n),
    phone: null as string | null,
    email: null as string | null,
    gender: null as 'male' | 'female' | 'other' | null,
    dateOfBirth: null as Date | null,
    goal: null as string | null,
    preferredTime: null as string | null,
    notes: '',
    ...statusFields(status),
    followUpOn: null as Date | null,
    followUps: [] as { at: Date; by: unknown; note: string; nextFollowUpOn: Date }[],
    lostReason: null as string | null,
    lostNote: null as string | null,
    closedAt: null as Date | null,
    closedBy: null as unknown,
    userId: null as unknown,
    purgeAt: null as Date | null,
    createdBy: staff('admin'),
    updatedBy: staff('admin'),
    clientId: `seed-inquiry-${n}`,
    createdAt,
    updatedAt: createdAt,
    ...fields,
  });

  const lostAt = ago(10);
  return [
    inquiry(1, 'new', ago(1), {
      name: 'Ananya',
      phone: '+919000100001',
      source: 'walk_in',
      goal: 'fat_loss',
      preferredTime: 'evening',
      followUpOn: day(0),
    }),
    inquiry(2, 'follow_up', ago(7), {
      name: 'Karan',
      phone: '+919000100002',
      source: 'phone',
      goal: 'muscle_gain',
      preferredTime: 'morning',
      followUpOn: day(-2),
      followUps: [
        {
          at: ago(5),
          by: staff('admin'),
          note: 'Called. Asked about morning batches.',
          nextFollowUpOn: day(-4),
        },
        {
          at: ago(3),
          by: staff('owner'),
          note: 'No answer, left a message.',
          nextFollowUpOn: day(-2),
        },
      ],
      updatedAt: ago(3),
    }),
    inquiry(3, 'follow_up', ago(4), {
      name: 'Sneha',
      phone: '+919000100003',
      source: 'referral',
      goal: 'general_fitness',
      preferredTime: 'flexible',
      followUpOn: day(3),
      followUps: [
        {
          at: ago(1),
          by: staff('admin'),
          note: 'Visiting with a friend on the weekend.',
          nextFollowUpOn: day(3),
        },
      ],
      updatedAt: ago(1),
    }),
    inquiry(4, 'lost', ago(20), {
      name: 'Vivek',
      phone: '+919000100004',
      source: 'social',
      goal: 'strength',
      lostReason: 'price',
      closedAt: lostAt,
      closedBy: staff('owner'),
      purgeAt: purgeAtFor('lost', lostAt),
      updatedAt: lostAt,
    }),
    inquiry(5, 'enrolled', ago(30), {
      name: 'Aarav',
      source: 'walk_in',
      goal: 'muscle_gain',
      closedAt: ago(25),
      closedBy: staff('admin'),
      userId: byKey('aarav')._id,
      updatedAt: ago(25),
    }),
    inquiry(6, 'new', ago(0), {
      name: 'Kabir S.',
      phone: byKey('kabir').phone,
      source: 'walk_in',
      followUpOn: day(1),
    }),
  ];
}
