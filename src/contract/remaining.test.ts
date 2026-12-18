import { describe, expect, it } from 'vitest';
import * as contract from './index';

// Contract shapes added by the remaining-backend work (club settings, water, plan, levels, absences,
// the pass, the public enquiry and AI calls). One block per task.

describe('club settings contract', () => {
  it('accepts a partial update, and refuses an empty one or an unknown key', () => {
    const ok = contract.updateClubSettingsSchema.safeParse({ staffQrMode: 'rotating' });
    expect(ok.success).toBe(true);
    expect(contract.updateClubSettingsSchema.safeParse({}).success).toBe(false);
    expect(contract.updateClubSettingsSchema.safeParse({ nope: 1 }).success).toBe(false);
    expect(contract.updateClubSettingsSchema.safeParse({ staffQrMode: 'wall' }).success).toBe(
      false,
    );
  });

  it('has the documented defaults and the audit action', () => {
    expect(contract.CLUB_SETTINGS_DEFAULT).toEqual({
      leaderboardNames: true,
      staffQrMode: 'both',
      memberPass: true,
    });
    expect(contract.STAFF_QR_MODES).toEqual(['static', 'both', 'rotating']);
    expect(contract.AUDIT_ACTIONS).toContain('club_settings.update');
  });
});
