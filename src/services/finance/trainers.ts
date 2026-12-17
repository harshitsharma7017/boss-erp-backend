import type { ClientSession } from 'mongoose';
import { TRAINER_CLIENT_LIMIT_DEFAULT } from '../../contract';
import { BusinessSettings } from '../../models/business-settings';
import { Membership } from '../../models/membership';

export async function trainerClientLimit(session?: ClientSession): Promise<number> {
  const row = await BusinessSettings.findOne({ key: 'default' })
    .session(session ?? null)
    .lean();
  return row?.trainerClientLimit ?? TRAINER_CLIENT_LIMIT_DEFAULT;
}

/** Distinct members whose membership active today names this trainer (upcoming ones excluded). */
export async function clientCount(
  trainerId: string,
  today: string,
  session?: ClientSession,
): Promise<number> {
  const members = await Membership.distinct('memberId', {
    trainerId,
    voidedAt: null,
    startDate: { $lte: today },
    endDate: { $gte: today },
  }).session(session ?? null);
  return members.length;
}
