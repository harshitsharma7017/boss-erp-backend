import { Report } from '../../models/report';

export type ReportedType = 'post' | 'story' | 'comment';

/** Ids of content this member reported, in any state. It never comes back for them (and they are never told the outcome). */
export async function reportedIds(meId: string, type: ReportedType): Promise<Set<string>> {
  const rows = await Report.find({ reporterId: meId, targetType: type }, { targetId: 1 }).lean();
  return new Set(rows.map((r) => String(r.targetId)));
}
