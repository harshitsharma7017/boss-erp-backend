import type {
  ExpenseCategory,
  MarketingChannel,
  MembershipSource,
  PaymentMethod,
} from '../../contract';
import { financialYear, membershipEndDate } from '../../domain/finance/dates';
import { discountPaise } from '../../domain/finance/pricing';
import { formatReceiptNo, receiptCounterId } from '../../domain/finance/receipt';
import { addDays, todayIst } from '../../domain/roster-rules';
import { nameKeyOf } from '../../domain/text/name-key';
import { KIND, oid } from './ids';
import { byKey } from './users';

const rupees = (n: number) => n * 100;

/** The start date whose `months`-month membership ends exactly on `end` (or the nearest before it). */
export function startFor(end: string, months: number): string {
  for (let back = months * 28; back <= months * 31 + 1; back++) {
    const start = addDays(end, -back);
    if (membershipEndDate(start, months) === end) return start;
  }
  let start = addDays(end, -months * 30);
  while (membershipEndDate(start, months) > end) start = addDays(start, -1);
  return start;
}

/**
 * The membership core, dated relative to the seed day (IST) so e2e stays stable:
 * Aarav is Due (ends in 7 days), Diya renewed her 3-month Pilates into 12 months with 5,000 left to
 * pay, Kabir has the flat offer, Meera is Overdue, Rohan is Lapsed (after an existing membership he
 * had before the app), Ishaan has none. Prices are dev samples, not the gym's real list.
 */
export function buildFinance(now: Date) {
  const today = todayIst(now);
  const owner = byKey('owner')._id;
  const admin = byKey('admin')._id;
  const audit = { createdBy: owner, updatedBy: owner };
  const at = (date: string) => new Date(`${date}T06:30:00Z`); // noon IST that day

  const modeRow = (n: number, name: string, defaults: { plan: number; batch: number }) => ({
    _id: oid(KIND.mode, n),
    name,
    nameKey: nameKeyOf(name),
    active: true,
    sortOrder: n - 1,
    defaultPlanId: oid(KIND.plan, defaults.plan),
    defaultBatchId: oid(KIND.batch, defaults.batch),
    ...audit,
    clientId: `seed-mode-${n}`,
    createdAt: now,
    updatedAt: now,
  });
  const GYM = 1;
  const PILATES = 2;
  const modes = [
    modeRow(GYM, 'Gym', { plan: 2, batch: 1 }),
    modeRow(PILATES, 'Pilates', { plan: 6, batch: 3 }),
  ];
  const modeName = ['', 'Gym', 'Pilates'];

  const planSpecs: [number, number, string, number, number][] = [
    [1, GYM, 'Gym 1 month', 1, 1500],
    [2, GYM, 'Gym 3 months', 3, 4000],
    [3, GYM, 'Gym 6 months', 6, 7000],
    [4, GYM, 'Gym 12 months', 12, 12000],
    [5, PILATES, 'Pilates 1 month', 1, 3000],
    [6, PILATES, 'Pilates 3 months', 3, 8000],
    [7, PILATES, 'Pilates 12 months', 12, 28000],
  ];
  const plans = planSpecs.map(([n, mode, name, months, fee]) => ({
    _id: oid(KIND.plan, n),
    modeId: oid(KIND.mode, mode),
    name,
    nameKey: nameKeyOf(name),
    durationMonths: months,
    feePaise: rupees(fee),
    active: true,
    ...audit,
    clientId: `seed-plan-${n}`,
    createdAt: now,
    updatedAt: now,
  }));
  const plan = (n: number) => plans[n - 1]!;

  const batchSpecs: [number, number, string, string, string, string, number][] = [
    [1, GYM, 'Morning floor', '06:00', '10:00', 'trainerA', 60],
    [2, GYM, 'Evening floor', '17:00', '21:00', 'trainerC', 60],
    [3, PILATES, '7 AM', '07:00', '08:00', 'trainerB', 12],
    [4, PILATES, '6 PM', '18:00', '19:00', 'trainerE', 12],
  ];
  const batches = batchSpecs.map(([n, mode, name, start, end, trainer, capacity]) => ({
    _id: oid(KIND.batch, n),
    modeId: oid(KIND.mode, mode),
    name,
    days: [1, 2, 3, 4, 5, 6],
    startTime: start,
    endTime: end,
    trainerId: byKey(trainer)._id,
    capacity,
    active: true,
    ...audit,
    clientId: `seed-batch-${n}`,
    createdAt: now,
    updatedAt: now,
  }));
  const batch = (n: number) => batches[n - 1]!;
  const batchLabel = (n: number) => `${batch(n).name} ${batch(n).startTime}–${batch(n).endTime}`;

  const offerSpecs = [
    [1, 'New Year 10%', 'percent', 10, -10, 20, [], true],
    [2, 'Flat ₹500 off annual', 'flat', rupees(500), -90, 60, [4], true],
    [3, 'Monsoon 15%', 'percent', 15, -200, -150, [], false],
  ] as const;
  const offers = offerSpecs.map(([n, name, kind, value, from, to, planNs, active]) => ({
    _id: oid(KIND.offer, n),
    name,
    kind: kind as 'percent' | 'flat',
    value,
    validFrom: addDays(today, from),
    validTo: addDays(today, to),
    planIds: planNs.map((p) => oid(KIND.plan, p)),
    active,
    ...audit,
    clientId: `seed-offer-${n}`,
    createdAt: now,
    updatedAt: now,
  }));
  const offer = (n: number) => offers[n - 1]!;

  interface MembershipSpec {
    n: number;
    member: string;
    planN: number;
    start: string;
    batchN: number | null;
    trainer: string | null;
    offerN?: number;
    kind: 'new' | 'renewal';
    source?: MembershipSource;
    previous?: number;
    priorPaid?: number;
    soldBy: 'admin' | 'owner';
  }
  const specs: MembershipSpec[] = [];
  const add = (s: MembershipSpec) => specs.push(s);

  // Rohan: an existing membership from before the app, then a 3-month one that lapsed 40 days ago.
  const rohan3Start = startFor(addDays(today, -40), 3);
  const rohan1Start = startFor(addDays(rohan3Start, -1), 1);
  add({
    n: 1,
    member: 'aarav',
    planN: 2,
    start: startFor(addDays(today, 7), 3),
    batchN: 1,
    trainer: 'trainerA',
    kind: 'new',
    soldBy: 'admin',
  });
  // Diya: 3-month Pilates with the (now past) Monsoon offer, then renewed into 12 months.
  const diya1Start = startFor(addDays(today, -100), 3);
  add({
    n: 2,
    member: 'diya',
    planN: 6,
    start: diya1Start,
    batchN: 3,
    trainer: 'trainerB',
    offerN: 3,
    kind: 'new',
    soldBy: 'admin',
  });
  add({
    n: 3,
    member: 'diya',
    planN: 7,
    start: addDays(addDays(today, -100), 1),
    batchN: 3,
    trainer: 'trainerB',
    kind: 'renewal',
    previous: 2,
    soldBy: 'owner',
  });
  add({
    n: 4,
    member: 'kabir',
    planN: 4,
    start: addDays(today, -30),
    batchN: 1,
    trainer: 'trainerA',
    offerN: 2,
    kind: 'new',
    soldBy: 'admin',
  });
  add({
    n: 5,
    member: 'meera',
    planN: 5,
    start: startFor(addDays(today, -3), 1),
    batchN: 4,
    trainer: 'trainerE',
    kind: 'new',
    soldBy: 'admin',
  });
  add({
    n: 6,
    member: 'rohan',
    planN: 1,
    start: rohan1Start,
    batchN: null,
    trainer: null,
    kind: 'new',
    source: 'migrated',
    priorPaid: rupees(1500),
    soldBy: 'owner',
  });
  add({
    n: 7,
    member: 'rohan',
    planN: 2,
    start: rohan3Start,
    batchN: 2,
    trainer: 'trainerC',
    kind: 'renewal',
    previous: 6,
    soldBy: 'admin',
  });

  const mId = (n: number) => oid(KIND.membership, n);

  interface PaymentSpec {
    membership: number;
    amount: number;
    on: string;
    method: PaymentMethod;
    reference: string | null;
    by: 'admin' | 'owner';
    void?: string;
  }
  const startOf = (n: number) => specs[n - 1]!.start;
  const pays: PaymentSpec[] = [
    {
      membership: 1,
      amount: 2000,
      on: startOf(1),
      method: 'upi',
      reference: '412345670001',
      by: 'admin',
    },
    {
      membership: 1,
      amount: 2000,
      on: addDays(startOf(1), 5),
      method: 'cash',
      reference: null,
      by: 'admin',
    },
    { membership: 2, amount: 3400, on: startOf(2), method: 'cash', reference: null, by: 'admin' },
    {
      membership: 2,
      amount: 3400,
      on: addDays(startOf(2), 3),
      method: 'upi',
      reference: '412345670002',
      by: 'admin',
    },
    {
      membership: 3,
      amount: 15000,
      on: startOf(3),
      method: 'bank_transfer',
      reference: 'UTR26120900123',
      by: 'owner',
    },
    {
      membership: 3,
      amount: 8000,
      on: addDays(today, -60),
      method: 'card',
      reference: '4421',
      by: 'admin',
    },
    {
      membership: 4,
      amount: 6000,
      on: startOf(4),
      method: 'upi',
      reference: '412345670003',
      by: 'admin',
    },
    {
      membership: 4,
      amount: 5500,
      on: addDays(today, -10),
      method: 'cash',
      reference: null,
      by: 'admin',
    },
    { membership: 5, amount: 1500, on: startOf(5), method: 'cash', reference: null, by: 'admin' },
    {
      membership: 5,
      amount: 3000,
      on: addDays(startOf(5), 2),
      method: 'cash',
      reference: null,
      by: 'admin',
      void: 'Entered twice',
    },
    {
      membership: 5,
      amount: 1500,
      on: addDays(startOf(5), 2),
      method: 'upi',
      reference: '412345670004',
      by: 'admin',
    },
    { membership: 7, amount: 2500, on: startOf(7), method: 'cash', reference: null, by: 'admin' },
    {
      membership: 7,
      amount: 1500,
      on: addDays(startOf(7), 10),
      method: 'upi',
      reference: '412345670005',
      by: 'admin',
    },
  ];
  // Receipt numbers follow the financial year, in the order the payments were received.
  const order = pays
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.on.localeCompare(b.p.on) || a.i - b.i);
  const seq = new Map<string, number>();
  const receipt = new Map<number, string>();
  for (const { p, i } of order) {
    const fy = financialYear(p.on);
    const next = (seq.get(fy) ?? 0) + 1;
    seq.set(fy, next);
    receipt.set(i, formatReceiptNo(fy, next));
  }
  const payments = pays.map((p, i) => {
    const m = specs[p.membership - 1]!;
    return {
      _id: oid(KIND.payment, i + 1),
      membershipId: mId(p.membership),
      memberId: byKey(m.member)._id,
      amountPaise: rupees(p.amount),
      method: p.method,
      reference: p.reference,
      receivedOn: p.on,
      receiptNo: receipt.get(i)!,
      recordedBy: p.by === 'owner' ? owner : admin,
      clientId: `seed-payment-${i + 1}`,
      voidedAt: p.void ? at(p.on) : null,
      voidedBy: p.void ? owner : null,
      voidReason: p.void ?? null,
      createdAt: at(p.on),
      updatedAt: at(p.on),
    };
  });
  const paidOf = (n: number) =>
    payments
      .filter((p) => p.membershipId.equals(mId(n)) && !p.voidedAt)
      .reduce((sum, p) => sum + p.amountPaise, 0);

  const memberships = specs.map((s) => {
    const pl = plan(s.planN);
    const off = s.offerN ? offer(s.offerN) : null;
    const discount = off ? discountPaise(off, pl.feePaise) : 0;
    return {
      _id: mId(s.n),
      memberId: byKey(s.member)._id,
      kind: s.kind,
      source: s.source ?? ('sale' as MembershipSource),
      previousMembershipId: s.previous ? mId(s.previous) : null,
      plan: {
        planId: pl._id,
        name: pl.name,
        modeId: pl.modeId,
        modeName: modeName[s.planN <= 4 ? GYM : PILATES]!,
        durationMonths: pl.durationMonths,
        feePaise: pl.feePaise,
      },
      offer: off ? { offerId: off._id, name: off.name, kind: off.kind, value: off.value } : null,
      discountPaise: discount,
      pricePaise: pl.feePaise - discount,
      priorPaidPaise: s.priorPaid ?? 0,
      paidPaise: paidOf(s.n),
      soldOn: s.start,
      startDate: s.start,
      endDate: membershipEndDate(s.start, pl.durationMonths),
      batchId: s.batchN ? batch(s.batchN)._id : null,
      batchLabel: s.batchN ? batchLabel(s.batchN) : null,
      trainerId: s.trainer ? byKey(s.trainer)._id : null,
      note: '',
      soldBy: s.soldBy === 'owner' ? owner : admin,
      clientId: `seed-membership-${s.n}`,
      voidedAt: null,
      voidedBy: null,
      voidReason: null,
      createdAt: at(s.start),
      updatedAt: at(s.start),
    };
  });

  const assignments = memberships
    .filter((m) => m.trainerId)
    .map((m, i) => ({
      _id: oid(KIND.assignment, i + 1),
      memberId: m.memberId,
      trainerId: m.trainerId!,
      membershipId: m._id,
      from: m.startDate,
      to: null as string | null,
      reason: 'membership_start' as const,
      by: m.soldBy,
      at: m.createdAt,
    }));

  // Meera (overdue) already had her 7-day, 3-day and end-date reminders, sent as app notifications
  // with no outside message. Aarav has none: his 7-day stage is due today, so the first sweep sends
  // it (and Meera's overdue one), which is what the renewals e2e looks for.
  const meera = memberships.find((m) => m.memberId.equals(byKey('meera')._id))!;
  const sentOn = (date: string) => new Date(`${date}T04:00:00Z`); // 09:30 IST
  const reminderStages = [
    ['d7', -7],
    ['d3', -3],
    ['d0', 0],
  ] as const;
  const notifications = reminderStages.map(([stage, offset], i) => ({
    _id: oid(KIND.notification, i + 1),
    userId: meera.memberId,
    type: 'renewal_reminder' as const,
    payload: {
      membershipId: String(meera._id),
      stage,
      endDate: meera.endDate,
      planName: meera.plan.name,
    },
    push: { status: 'skipped' as const, attempts: 0, lastError: null },
    sentAt: null,
    readAt: stage === 'd0' ? null : sentOn(addDays(meera.endDate, offset + 1)),
    createdAt: sentOn(addDays(meera.endDate, offset)),
  }));
  const renewalReminders = reminderStages.map(([stage, offset], i) => ({
    _id: oid(KIND.renewalReminder, i + 1),
    membershipId: meera._id,
    memberId: meera.memberId,
    stage,
    status: 'sent' as const,
    notificationId: notifications[i]!._id,
    message: 'not_configured' as const,
    at: sentOn(addDays(meera.endDate, offset)),
  }));

  // Expenses: six months of rent, some salaries, utilities and one piece of equipment, and the
  // marketing the leads report (phase D) divides by. Dates are the same day of each month back from
  // the seed month, held at today for the current month so none is in the future.
  const monthBack = (back: number, day: number) => {
    const index = Number(today.slice(0, 4)) * 12 + (Number(today.slice(5, 7)) - 1) - back;
    const date = `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return date > today ? today : date;
  };
  interface ExpenseSpec {
    back: number;
    day: number;
    category: ExpenseCategory;
    rupees: number;
    note?: string;
    channel?: MarketingChannel;
    campaign?: string;
    void?: string;
  }
  const expenseSpecs: ExpenseSpec[] = [
    ...[5, 4, 3, 2, 1, 0].map((back): ExpenseSpec => ({
      back,
      day: 1,
      category: 'rent',
      rupees: 60000,
      note: 'Studio rent',
    })),
    ...[3, 2, 1].map((back): ExpenseSpec => ({
      back,
      day: 28,
      category: 'salaries',
      rupees: 30000,
      note: 'Staff pay',
    })),
    { back: 4, day: 5, category: 'utilities', rupees: 8500, note: 'Electricity' },
    { back: 3, day: 5, category: 'utilities', rupees: 9200, note: 'Electricity' },
    { back: 2, day: 5, category: 'utilities', rupees: 8800, note: 'Electricity' },
    { back: 1, day: 5, category: 'utilities', rupees: 9600, note: 'Electricity' },
    { back: 1, day: 6, category: 'utilities', rupees: 9600, void: 'Entered twice' },
    { back: 3, day: 12, category: 'equipment', rupees: 45000, note: 'Two treadmills serviced' },
    { back: 2, day: 20, category: 'marketing', rupees: 3000, channel: 'print', note: 'Pamphlets' },
    {
      back: 1,
      day: 10,
      category: 'marketing',
      rupees: 15000,
      channel: 'meta_ads',
      campaign: 'New Year Transformation',
    },
    {
      back: 1,
      day: 15,
      category: 'marketing',
      rupees: 8000,
      channel: 'meta_ads',
      campaign: 'Pilates Launch',
    },
    {
      back: 0,
      day: 2,
      category: 'marketing',
      rupees: 12000,
      channel: 'meta_ads',
      campaign: 'New Year Transformation',
    },
  ];
  const expenses = expenseSpecs.map((e, i) => {
    const date = monthBack(e.back, e.day);
    return {
      _id: oid(KIND.expense, i + 1),
      date,
      category: e.category,
      amountPaise: rupees(e.rupees),
      note: e.note ?? '',
      channel: e.category === 'marketing' ? (e.channel ?? 'other') : null,
      campaign: e.campaign ?? null,
      campaignKey: e.campaign ? nameKeyOf(e.campaign) : null,
      recordedBy: owner,
      clientId: `seed-expense-${i + 1}`,
      voidedAt: e.void ? at(date) : null,
      voidedBy: e.void ? owner : null,
      voidReason: e.void ?? null,
      createdAt: at(date),
      updatedAt: at(date),
    };
  });

  const counters = [...seq.entries()].map(([fy, n]) => ({ _id: receiptCounterId(fy), seq: n }));
  const businessSettings = [
    { key: 'default', trainerClientLimit: 25, updatedBy: owner, createdAt: now, updatedAt: now },
  ];
  return {
    modes,
    plans,
    batches,
    offers,
    memberships,
    payments,
    assignments,
    counters,
    businessSettings,
    renewalReminders,
    notifications,
    expenses,
  };
}
