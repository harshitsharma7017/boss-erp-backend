import { CALL_SETTINGS_DEFAULT, type CallSettings } from '../../contract';
import { CallSettingsModel } from '../../models/call-settings';

/** The receptionist's settings; the defaults (off) when the owner has never saved them. */
export async function loadCallSettings(): Promise<CallSettings> {
  const row = await CallSettingsModel.findOne({ key: 'default' }).lean();
  if (!row) return { ...CALL_SETTINGS_DEFAULT, languages: [...CALL_SETTINGS_DEFAULT.languages] };
  return {
    enabled: row.enabled,
    hoursFrom: row.hoursFrom,
    hoursTo: row.hoursTo,
    languages: [...row.languages],
    greeting: row.greeting,
    neverQuoteFees: row.neverQuoteFees,
    handoff: 'front_desk',
  };
}
