import type { Types } from 'mongoose';
import {
  inquiryListItemSchema,
  inquirySchema,
  type Inquiry as InquiryDto,
  type InquiryListItem,
} from '../../contract';
import { dueState } from '../../domain/inquiries/rules';
import { systemActorView } from '../../domain/inquiries/system-actors';
import type { InquiryRow } from '../../models/inquiry';
import { User } from '../../models/user';
import { loadAuthors } from '../feed/dto';

export interface MemberRef {
  id: string;
  firstName: string;
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** Staff-only. Phone and email are returned here and nowhere else. */
export function inquiryListItem(row: InquiryRow, today: string): InquiryListItem {
  const followUpOn = row.followUpOn ? isoDay(row.followUpOn) : null;
  return inquiryListItemSchema.parse({
    id: String(row._id),
    name: row.name,
    phone: row.phone ?? null,
    email: row.email ?? null,
    source: row.source,
    origin: row.origin ?? 'staff',
    campaign: row.campaign ?? null,
    goal: row.goal ?? null,
    preferredTime: row.preferredTime ?? null,
    status: row.status,
    followUpOn,
    due: dueState(followUpOn, row.status, today),
    createdAt: row.createdAt.toISOString(),
    closedAt: row.closedAt ? row.closedAt.toISOString() : null,
  });
}

export async function memberRef(userId: Types.ObjectId | null | undefined) {
  if (!userId) return null;
  const u = await User.findById(userId, { firstName: 1 }).lean();
  return u ? { id: String(u._id), firstName: u.firstName } : null;
}

/** The full detail shape. `match` is computed by the caller (open inquiries only). */
export async function inquiryDto(
  row: InquiryRow,
  today: string,
  match: MemberRef | null = null,
): Promise<InquiryDto> {
  const [people, member] = await Promise.all([
    loadAuthors([row.createdBy, ...row.followUps.map((f) => f.by)]),
    memberRef(row.userId),
  ]);
  const person = (id: Types.ObjectId) =>
    people.get(String(id)) ??
    systemActorView(String(id)) ?? {
      id: String(id),
      firstName: 'Former staff',
      role: 'admin' as const,
    };
  return inquirySchema.parse({
    ...inquiryListItem(row, today),
    gender: row.gender ?? null,
    dateOfBirth: row.dateOfBirth ? isoDay(row.dateOfBirth) : null,
    notes: row.notes,
    lostReason: row.lostReason ?? null,
    lostNote: row.lostNote ?? null,
    createdBy: person(row.createdBy),
    consent: row.consent
      ? { version: row.consent.version, at: row.consent.at.toISOString() }
      : null,
    followUps: [...row.followUps].reverse().map((f) => ({
      id: String(f._id),
      at: f.at.toISOString(),
      by: person(f.by),
      note: f.note,
      nextFollowUpOn: isoDay(f.nextFollowUpOn),
    })),
    member,
    match,
    updatedAt: row.updatedAt.toISOString(),
  });
}
