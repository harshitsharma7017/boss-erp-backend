import { CLUB_SETTINGS_DEFAULT, type ClubSettings, type UpdateClubSettings } from '../contract';
import { audit } from '../lib/audit';
import { ClubSettingsModel } from '../models/club-settings';
import { withTx } from '../lib/tx';

/** The club switches; the defaults when the owner has never saved them. */
export async function loadClubSettings(): Promise<ClubSettings> {
  const row = await ClubSettingsModel.findOne({ key: 'default' }).lean();
  return {
    leaderboardNames: row?.leaderboardNames ?? CLUB_SETTINGS_DEFAULT.leaderboardNames,
    staffQrMode: row?.staffQrMode ?? CLUB_SETTINGS_DEFAULT.staffQrMode,
    memberPass: row?.memberPass ?? CLUB_SETTINGS_DEFAULT.memberPass,
  };
}

/**
 * Owner edit. Audited only when something changes, with key names and the new booleans and mode
 * (never personal data).
 */
export async function updateClubSettings(
  actorId: string,
  patch: UpdateClubSettings,
): Promise<ClubSettings> {
  return withTx(async (session) => {
    const before = await loadClubSettings();
    const after: ClubSettings = { ...before };
    const changed: string[] = [];
    for (const key of Object.keys(patch) as (keyof ClubSettings)[]) {
      const value = patch[key];
      if (value !== undefined && value !== before[key]) {
        (after as Record<string, unknown>)[key] = value;
        changed.push(key);
      }
    }
    if (changed.length === 0) return before;
    const row = await ClubSettingsModel.findOneAndUpdate(
      { key: 'default' },
      { $set: { ...after, updatedBy: actorId } },
      { upsert: true, returnDocument: 'after', session },
    );
    await audit(
      {
        actorId,
        action: 'club_settings.update',
        entity: 'club_settings',
        entityId: row!._id,
        before,
        after: { changed, settings: after },
      },
      { session },
    );
    return after;
  });
}
