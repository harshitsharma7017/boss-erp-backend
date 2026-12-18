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

describe('water contract', () => {
  it('goal accepts 1000 to 6000 in 250 steps only', () => {
    for (const goalMl of [1000, 3000, 3250, 6000]) {
      expect(contract.putWaterGoalSchema.safeParse({ goalMl }).success).toBe(true);
    }
    for (const goalMl of [750, 1100, 6250, 3000.5, '3000']) {
      expect(contract.putWaterGoalSchema.safeParse({ goalMl }).success).toBe(false);
    }
  });

  it('a day total is 0 to 10,000 ml', () => {
    expect(contract.putWaterDaySchema.safeParse({ ml: 0 }).success).toBe(true);
    expect(contract.putWaterDaySchema.safeParse({ ml: 10_000 }).success).toBe(true);
    expect(contract.putWaterDaySchema.safeParse({ ml: 10_001 }).success).toBe(false);
    expect(contract.putWaterDaySchema.safeParse({ ml: -250 }).success).toBe(false);
  });

  it('the query defaults to 7 days and caps at 30', () => {
    expect(contract.myWaterQuerySchema.parse({}).days).toBe(7);
    expect(contract.myWaterQuerySchema.safeParse({ days: '31' }).success).toBe(false);
    expect(contract.myWaterQuerySchema.safeParse({ days: '0' }).success).toBe(false);
  });
});
