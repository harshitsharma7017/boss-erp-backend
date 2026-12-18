import {
  INQUIRY_SOURCES,
  type InquirySource,
  type LeadsReport,
  type RangeQuery,
} from '../../contract';
import { costPerLead } from '../../domain/analytics/leads';
import { istMonth, monthBounds } from '../../domain/finance/dates';
import { campaignKeyOf } from '../../domain/leads/campaign';
import { todayIst } from '../../domain/roster-rules';
import { Expense } from '../../models/expense';
import { LeadMonthStat } from '../../models/lead-month-stat';
import { reportMonths } from './range';

interface Campaign {
  campaign: string;
  leads: number;
  enrolled: number;
  spendPaise: number;
}

/**
 * Leads and Meta cost per lead (task 15), owner only. Lead counts come from `lead_month_stats`, which
 * counts an inquiry in the IST month it was created (an imported lead in the month Meta gave), so
 * history survives the purge of lost inquiries. Spend is the owner's live marketing expenses tagged
 * Meta ads, by expense date. Cost per lead is spend / Meta leads (see `costPerLead`), by month and by
 * campaign; campaigns match on `campaignKeyOf` on both sides, so case and spacing never split one.
 * Nothing here is synced from Meta: `dataSources` says so.
 */
export async function leadsReport(q: RangeQuery, now: Date): Promise<LeadsReport> {
  const today = todayIst(now);
  const months = reportMonths(q, today);
  const first = monthBounds(q.from).first;
  const last = monthBounds(q.to).last;

  const [stats, spend] = await Promise.all([
    LeadMonthStat.find({ month: { $gte: q.from, $lte: q.to } }).lean(),
    Expense.aggregate<{
      _id: { month: string; campaignKey: string | null };
      campaign: string | null;
      total: number;
    }>([
      {
        $match: {
          voidedAt: null,
          category: 'marketing',
          channel: 'meta_ads',
          date: { $gte: first, $lte: last },
        },
      },
      {
        $group: {
          _id: { month: { $substrBytes: ['$date', 0, 7] }, campaignKey: '$campaignKey' },
          campaign: { $first: '$campaign' },
          total: { $sum: '$amountPaise' },
        },
      },
    ]),
  ]);

  const campaigns = new Map<string, Campaign>();
  const campaignOf = (key: string, name: string | null): Campaign => {
    let c = campaigns.get(key);
    if (!c) {
      c = { campaign: name ?? key, leads: 0, enrolled: 0, spendPaise: 0 };
      campaigns.set(key, c);
    }
    return c;
  };

  let unassignedLeads = 0;
  let unassignedSpendPaise = 0;
  const monthRows = months.map((month) => {
    const bySource = Object.fromEntries(INQUIRY_SOURCES.map((s) => [s, 0])) as Record<
      InquirySource,
      number
    >;
    let metaEnrolled = 0;
    for (const s of stats.filter((x) => x.month === month)) {
      bySource[s.source] += s.created;
      if (s.source !== 'meta_ads') continue;
      metaEnrolled += s.enrolled;
      const key = campaignKeyOf(s.campaignKey ?? '');
      if (!key) {
        unassignedLeads += s.created;
        continue;
      }
      const c = campaignOf(key, s.campaign ?? null);
      c.leads += s.created;
      c.enrolled += s.enrolled;
    }
    let metaSpendPaise = 0;
    for (const e of spend.filter((x) => x._id.month === month)) {
      metaSpendPaise += e.total;
      const key = campaignKeyOf(e._id.campaignKey ?? '');
      if (!key) {
        unassignedSpendPaise += e.total;
        continue;
      }
      campaignOf(key, e.campaign).spendPaise += e.total;
    }
    const metaLeads = bySource.meta_ads;
    return {
      month,
      bySource,
      totalLeads: INQUIRY_SOURCES.reduce((n, s) => n + bySource[s], 0),
      metaLeads,
      metaEnrolled,
      metaSpendPaise,
      ...costPerLead(metaSpendPaise, metaLeads),
      partial: month === istMonth(today),
    };
  });

  const total = (f: (m: (typeof monthRows)[number]) => number) =>
    monthRows.reduce((n, m) => n + f(m), 0);
  const metaLeads = total((m) => m.metaLeads);
  const metaSpendPaise = total((m) => m.metaSpendPaise);
  return {
    from: q.from,
    to: q.to,
    currentMonth: istMonth(today),
    dataSources: { leads: 'staff_entry_and_csv_import', spend: 'owner_expenses', synced: false },
    months: monthRows,
    campaigns: [...campaigns.values()]
      .map((c) => ({ ...c, ...costPerLead(c.spendPaise, c.leads) }))
      .sort(
        (a, b) =>
          b.leads - a.leads || b.spendPaise - a.spendPaise || a.campaign.localeCompare(b.campaign),
      ),
    unassignedSpendPaise,
    unassignedLeads,
    totals: {
      metaLeads,
      metaEnrolled: total((m) => m.metaEnrolled),
      metaSpendPaise,
      ...costPerLead(metaSpendPaise, metaLeads),
    },
  };
}
