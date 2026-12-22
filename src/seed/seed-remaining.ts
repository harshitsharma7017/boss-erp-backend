import { CALL_SETTINGS_DEFAULT, CLUB_SETTINGS_DEFAULT } from '../contract';
import { NoopJobQueue } from '../jobs/queue';
import { runAbsenceSweep } from '../jobs/handlers/absence-sweep';
import { Absence } from '../models/absence';
import { CallLog } from '../models/call-log';
import { CallSettingsModel } from '../models/call-settings';
import { CallTranscript } from '../models/call-transcript';
import { ClubSettingsModel } from '../models/club-settings';
import { PublicEnquiryLimit } from '../models/public-enquiry-limit';
import { User } from '../models/user';
import { WaterLog } from '../models/water-log';
import { XpEvent } from '../models/xp-event';
import { XpStats } from '../models/xp-stats';
import { Notifier } from '../services/notifier';
import { refreshXp } from '../services/xp/refresh';
import { buildRemaining } from './fixtures/remaining';

/** The models behind the water, club, XP, absence and AI-call features, so their indexes exist. */
export const remainingIndexes = () => [
  WaterLog.syncIndexes(),
  ClubSettingsModel.syncIndexes(),
  XpEvent.syncIndexes(),
  XpStats.syncIndexes(),
  Absence.syncIndexes(),
  CallLog.syncIndexes(),
  CallTranscript.syncIndexes(),
  CallSettingsModel.syncIndexes(),
  PublicEnquiryLimit.syncIndexes(),
];

/**
 * Inserts the water, club-setting, call-log, XP and absence data. Runs last, after the check-ins and
 * memberships exist. Notifications made here (absence alerts) are in-app only: the queue is a no-op,
 * so a seed never sends a push. XP is rebuilt silently, so nobody starts with a level-up alert.
 */
export async function seedRemaining(now: Date) {
  const r = buildRemaining(now);
  await User.updateOne({ _id: r.aaravId }, { $set: { waterGoalMl: r.waterGoalMl } });
  await WaterLog.insertMany(r.waterLogs);
  await ClubSettingsModel.create({ key: 'default', ...CLUB_SETTINGS_DEFAULT });
  await CallSettingsModel.create({ key: 'default', ...CALL_SETTINGS_DEFAULT }); // calls off
  await CallLog.insertMany(r.callLogs);

  const silent = { notify: async () => [], dispatch: async () => undefined } as unknown as Notifier;
  const members = await User.find({ role: 'member' }, { _id: 1 }).sort({ _id: 1 }).lean();
  for (const m of members) await refreshXp(String(m._id), now, { notifier: silent });

  const notifier = new Notifier(new NoopJobQueue());
  await runAbsenceSweep(now, { notifier }, { anyHour: true });
}
