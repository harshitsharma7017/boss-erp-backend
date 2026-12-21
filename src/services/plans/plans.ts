import type { MemberPlan, PlanInput } from '../../contract';
import { ageOn } from '../../domain/buddy/eligibility';
import { PLAN_TEMPLATES_VERSION, buildPlan } from '../../domain/plans/templates';
import { todayIst } from '../../domain/roster-rules/week';
import { MemberPlanModel } from '../../models/member-plan';
import { User } from '../../models/user';

/** The stored answers turned into a plan with today's templates. No calorie figure for a minor or an unknown age. */
async function view(
  memberId: string,
  row: { input: PlanInput; updatedAt: Date },
  now: Date,
): Promise<MemberPlan> {
  const user = await User.findById(memberId, { dateOfBirth: 1 }).lean();
  const adult = !!user?.dateOfBirth && ageOn(user.dateOfBirth, todayIst(now)) >= 18;
  return {
    ...buildPlan(row.input, { adult }),
    templatesVersion: PLAN_TEMPLATES_VERSION,
    updatedAt: row.updatedAt.toISOString(),
  };
}

const plain = (i: PlanInput): PlanInput => ({
  goal: i.goal,
  days: i.days,
  level: i.level,
  mode: i.mode,
  food: i.food,
});

export async function getPlan(memberId: string, now: Date): Promise<MemberPlan | null> {
  const row = await MemberPlanModel.findOne({ memberId }).lean();
  return row
    ? view(memberId, { input: plain(row.input as PlanInput), updatedAt: row.updatedAt }, now)
    : null;
}

/** Saves the answers (one row per member; a second PUT replaces them) and returns the plan. */
export async function savePlan(memberId: string, input: PlanInput, now: Date): Promise<MemberPlan> {
  const write = () =>
    MemberPlanModel.updateOne(
      { memberId },
      {
        $set: { input, templatesVersion: PLAN_TEMPLATES_VERSION, updatedAt: new Date() },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true },
    );
  try {
    await write();
  } catch (e) {
    if ((e as { code?: number }).code !== 11000) throw e; // two devices at once
    await write();
  }
  return (await getPlan(memberId, now))!;
}

export async function deletePlan(memberId: string): Promise<void> {
  await MemberPlanModel.deleteOne({ memberId });
}
