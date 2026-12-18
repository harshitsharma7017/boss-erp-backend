import { purgeAtFor, statusFields } from '../../domain/inquiries/rules';
import { campaignKeyOf } from '../../domain/leads/campaign';
import { addDays, todayIst } from '../../domain/roster-rules';
import { KIND, oid } from './ids';
import { byKey } from './users';

/**
 * Four Meta ads leads, as if staff had imported the Lead Ads CSV: two campaigns, last month and this
 * month, one of them lost. They match the seeded Meta spend (the phase C expenses): last month New
 * Year Transformation 15,000 and Pilates Launch 8,000, this month New Year Transformation 12,000.
 * So the leads report reads: last month 3 leads, spend 23,000, cost per lead 7,666.67; this month 1
 * lead, spend 12,000, cost per lead 12,000. Follow-ups are in the future, so the six original
 * inquiries still own the "due" tab. Mobiles are clearly fake (+9190001000NN).
 */
export function buildMetaLeads(now: Date) {
  const today = todayIst(now);
  const day = (offset: number) => new Date(`${addDays(today, offset)}T00:00:00Z`);
  const staff = byKey('admin')._id;
  // The same day of last month as the seed's expenses use, noon IST.
  const lastMonth = (d: number) => {
    const index = Number(today.slice(0, 4)) * 12 + (Number(today.slice(5, 7)) - 1) - 1;
    const date = `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return new Date(`${date}T06:30:00Z`);
  };

  const lead = (
    n: number,
    createdAt: Date,
    campaign: string,
    fields: Record<string, unknown> & { name: string; phone: string },
  ) => ({
    _id: oid(KIND.inquiry, 10 + n),
    email: null as string | null,
    gender: null,
    dateOfBirth: null,
    source: 'meta_ads' as const,
    campaign,
    campaignKey: campaignKeyOf(campaign),
    externalLeadId: `seed-meta-${n}`,
    goal: null,
    preferredTime: null,
    notes: '',
    ...statusFields('new'),
    followUpOn: null as Date | null,
    followUps: [] as { at: Date; by: unknown; note: string; nextFollowUpOn: Date }[],
    lostReason: null as string | null,
    lostNote: null as string | null,
    closedAt: null as Date | null,
    closedBy: null as unknown,
    userId: null,
    purgeAt: null as Date | null,
    createdBy: staff,
    updatedBy: staff,
    clientId: `seed-meta-lead-${n}`,
    createdAt,
    updatedAt: createdAt,
    ...fields,
  });

  const lostAt = lastMonth(16);
  const called = lastMonth(13);
  return [
    lead(1, lastMonth(12), 'New Year Transformation', {
      name: 'Ritika',
      phone: '+919000100011',
      ...statusFields('follow_up'),
      followUpOn: day(2),
      followUps: [
        { at: called, by: staff, note: 'Called. Wants evening batches.', nextFollowUpOn: day(2) },
      ],
      updatedAt: called,
    }),
    lead(2, lastMonth(14), 'New Year Transformation', {
      name: 'Manav',
      phone: '+919000100012',
      ...statusFields('lost'),
      lostReason: 'price',
      closedAt: lostAt,
      closedBy: staff,
      purgeAt: purgeAtFor('lost', lostAt),
      updatedAt: lostAt,
    }),
    lead(3, lastMonth(20), 'Pilates Launch', {
      name: 'Tanvi',
      phone: '+919000100013',
      followUpOn: day(5),
    }),
    lead(4, now, 'New Year Transformation', {
      name: 'Zoya',
      phone: '+919000100014',
      followUpOn: day(1),
    }),
  ];
}
