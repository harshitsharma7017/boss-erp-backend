import {
  buddyCandidateSchema,
  buddyMatchSchema,
  buddyMeSchema,
  buddyInviteSchema,
  buddyProfileSchema,
  type BuddyReasonDto,
} from '../../contract';
import { reasonText, type BuddyReason, type Ranked } from '../../domain/buddy';

/** The only place buddy DTOs are built; schema.parse strips any key the contract does not declare. */

export const reasonDtos = (reasons: BuddyReason[]): BuddyReasonDto[] =>
  reasons.map((r) => ({ ...r, text: reasonText(r) }));

export const personDto = (id: string, firstName: string) => ({
  id,
  firstName,
  role: 'member' as const,
});

export const candidateDto = (r: Ranked) =>
  buddyCandidateSchema.parse({
    member: personDto(r.member.memberId, r.member.firstName),
    usualSlot: r.member.profile.usualSlot,
    goal: r.member.profile.goal,
    score: r.score,
    reasons: reasonDtos(r.reasons),
  });

export const profileDto = (p: {
  goal: string;
  usualSlot: string;
  workoutType: string;
  level: string;
  bio?: string | null;
  womenOnly: boolean;
  consentAt: Date;
  updatedAt: Date;
}) =>
  buddyProfileSchema.parse({
    goal: p.goal,
    usualSlot: p.usualSlot,
    workoutType: p.workoutType,
    level: p.level,
    bio: p.bio ?? '',
    womenOnly: p.womenOnly,
    consentAt: p.consentAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  });

export const meDto = (input: unknown) => buddyMeSchema.parse(input);

export const inviteDto = (input: unknown) => buddyInviteSchema.parse(input);
export const matchDto = (input: unknown) => buddyMatchSchema.parse(input);
