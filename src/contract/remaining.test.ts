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

describe('plan contract', () => {
  const ok = { goal: 'lose_fat', days: 3, level: 'beginner', mode: 'gym', food: 'veg' };
  it('accepts the five answers and refuses unknown keys, 6 days or an unknown goal', () => {
    expect(contract.planInputSchema.safeParse(ok).success).toBe(true);
    expect(contract.planInputSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(contract.planInputSchema.safeParse({ ...ok, days: 6 }).success).toBe(false);
    expect(contract.planInputSchema.safeParse({ ...ok, goal: 'bulk' }).success).toBe(false);
    expect(contract.planInputSchema.safeParse({ ...ok, days: '3' }).success).toBe(false);
  });

  it('the answers are a closed set of 4 goals, 3 day counts, 2 levels, 2 modes and 3 foods', () => {
    expect(contract.PLAN_GOALS).toHaveLength(4);
    expect(contract.PLAN_DAYS).toEqual([3, 4, 5]);
    expect(contract.PLAN_LEVELS).toHaveLength(2);
    expect(contract.PLAN_MODES).toEqual(['gym', 'pilates']);
    expect(contract.PLAN_FOODS).toEqual(['veg', 'egg', 'nonveg']);
  });
});

describe('levels contract', () => {
  it('level_up is a notification type with its own payload', () => {
    expect(contract.NOTIFICATION_EVENT_TYPES).toContain('level_up');
    expect(contract.levelUpPayloadSchema.safeParse({ level: 2 }).success).toBe(true);
    expect(contract.levelUpPayloadSchema.safeParse({ level: 1 }).success).toBe(false);
    const n = {
      id: 'a',
      readAt: null,
      createdAt: '2026-12-18T00:00:00.000Z',
      type: 'level_up',
      payload: { level: 3 },
    };
    expect(contract.notificationSchema.safeParse(n).success).toBe(true);
  });

  it('a board entry has exactly rank, firstName, xp, level and you', () => {
    expect(Object.keys(contract.boardEntrySchema.shape).sort()).toEqual(
      ['firstName', 'level', 'rank', 'xp', 'you'].sort(),
    );
    expect(contract.LEADERBOARD_SIZE).toBe(10);
    expect(contract.XP_SOURCES).toHaveLength(6);
  });
});

describe('absences contract', () => {
  it('has the two notification types, their payloads and the audit action', () => {
    expect(contract.NOTIFICATION_EVENT_TYPES).toEqual(
      expect.arrayContaining(['absence_member', 'absence_client']),
    );
    expect(contract.AUDIT_ACTIONS).toContain('absence.contact');
    const member = { daysAway: 3, lastVisit: '2026-12-14' };
    expect(contract.absenceMemberPayloadSchema.safeParse(member).success).toBe(true);
    expect(
      contract.absenceClientPayloadSchema.safeParse({
        ...member,
        memberId: 'x',
        firstName: 'Kabir',
      }).success,
    ).toBe(true);
    const base = { id: 'a', readAt: null, createdAt: '2026-12-18T00:00:00.000Z' };
    expect(
      contract.notificationSchema.safeParse({ ...base, type: 'absence_member', payload: member })
        .success,
    ).toBe(true);
  });

  it('an away row needs at least 3 days', () => {
    const row = {
      member: { id: 'm', firstName: 'Kabir' },
      trainer: null,
      lastVisit: null,
      since: '2026-12-01',
      daysAway: 2,
      alert: { status: 'pending', at: null, toTrainer: false },
      contacted: null,
    };
    expect(contract.awayRowSchema.safeParse(row).success).toBe(false);
    expect(contract.awayRowSchema.safeParse({ ...row, daysAway: 3 }).success).toBe(true);
  });
});

describe('pass contract', () => {
  it('the scan request is a bounded string, and a deny result has no check-in', () => {
    expect(contract.passScanRequestSchema.safeParse({ qr: 'BOSS4.x' }).success).toBe(true);
    expect(contract.passScanRequestSchema.safeParse({ qr: '' }).success).toBe(false);
    expect(contract.passScanRequestSchema.safeParse({ qr: 'x'.repeat(201) }).success).toBe(false);
    const deny = {
      entry: 'deny',
      reason: 'no_active_membership',
      member: { id: 'm', firstName: 'Kabir' },
      membership: null,
      checkIn: null,
      alreadyCheckedIn: false,
    };
    expect(contract.passScanResultSchema.safeParse(deny).success).toBe(true);
    expect(contract.passScanResultSchema.safeParse({ ...deny, reason: 'other' }).success).toBe(
      false,
    );
  });
});

describe('inquiry contract (website and AI call leads)', () => {
  it('has the two new sources and the origins', () => {
    expect(contract.INQUIRY_SOURCES.slice(-2)).toEqual(['website', 'ai_call']);
    expect(contract.INQUIRY_ORIGINS).toEqual(['staff', 'website', 'ai_call']);
  });

  it('the lead report lists a count for every source, the new ones included', () => {
    const month = contract.leadsMonthSchema.shape.bySource.shape;
    expect(Object.keys(month)).toEqual([...contract.INQUIRY_SOURCES]);
  });

  it('a list item carries its origin, and the detail its consent', () => {
    expect(contract.inquiryListItemSchema.shape.origin.options).toEqual([
      'staff',
      'website',
      'ai_call',
    ]);
    expect(
      contract.inquirySchema.shape.consent.safeParse({ version: 'site-enquiry-v1', at: 'x' })
        .success,
    ).toBe(true);
    expect(contract.inquirySchema.shape.consent.safeParse(null).success).toBe(true);
  });
});

describe('public enquiry contract', () => {
  const ok = {
    name: 'Asha',
    mobile: '9000770001',
    consent: true,
    consentVersion: 'site-enquiry-v1',
    formToken: 't',
  };

  it('accepts a minimal form and defaults the message to empty', () => {
    const r = contract.publicEnquirySchema.parse(ok);
    expect(r.message).toBe('');
  });

  it('reads blank goal and time as absent and refuses unknown keys', () => {
    const r = contract.publicEnquirySchema.parse({ ...ok, goal: '', time: '' });
    expect(r.goal).toBeUndefined();
    expect(r.time).toBeUndefined();
    expect(contract.publicEnquirySchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });

  it('only offers goals and times that exist on an inquiry', () => {
    for (const g of contract.PUBLIC_ENQUIRY_GOALS) expect(contract.INQUIRY_GOALS).toContain(g);
    for (const t of contract.PUBLIC_ENQUIRY_TIMES) expect(contract.INQUIRY_TIMES).toContain(t);
  });

  it('answers with one fixed shape', () => {
    expect(contract.publicEnquiryAcceptedSchema.safeParse({ status: 'received' }).success).toBe(
      true,
    );
    expect(contract.publicEnquiryAcceptedSchema.safeParse({ status: 'created' }).success).toBe(
      false,
    );
  });
});

describe('AI calls contract', () => {
  it('the settings update needs a field, refuses unknown keys, and wants closing after opening', () => {
    const s = contract.updateCallSettingsSchema;
    expect(s.safeParse({}).success).toBe(false);
    expect(s.safeParse({ enabled: true }).success).toBe(true);
    expect(s.safeParse({ handoff: 'front_desk' }).success).toBe(true);
    expect(s.safeParse({ nope: 1 }).success).toBe(false);
    expect(s.safeParse({ hoursFrom: '10:00', hoursTo: '09:30' }).success).toBe(false);
    expect(s.safeParse({ hoursFrom: '09:00', hoursTo: '09:00' }).success).toBe(false);
    expect(s.safeParse({ hoursFrom: '09:00', hoursTo: '09:30' }).success).toBe(true);
    expect(s.safeParse({ hoursFrom: '09:15' }).success).toBe(false);
    expect(s.safeParse({ languages: [] }).success).toBe(false);
    expect(s.safeParse({ greeting: 'x'.repeat(301) }).success).toBe(false);
  });

  it('the default settings are off and valid', () => {
    expect(contract.CALL_SETTINGS_DEFAULT.enabled).toBe(false);
    expect(contract.callSettingsSchema.safeParse(contract.CALL_SETTINGS_DEFAULT).success).toBe(
      true,
    );
    expect(contract.AUDIT_ACTIONS).toContain('call_settings.update');
  });

  it('the webhook event is strict and bounded', () => {
    const ev = {
      event: 'call.completed',
      callId: 'abc-123',
      startedAt: '2026-12-18T05:00:00Z',
      endedAt: null,
      durationSec: 60,
      from: '+919000771031',
      language: 'en',
      classification: 'genuine',
    };
    const p = contract.callWebhookEventSchema;
    expect(p.safeParse(ev).success).toBe(true);
    expect(p.safeParse({ ...ev, extra: 1 }).success).toBe(false);
    expect(p.safeParse({ ...ev, callId: 'has space' }).success).toBe(false);
    expect(p.safeParse({ ...ev, event: 'call.started' }).success).toBe(false);
    expect(p.safeParse({ ...ev, durationSec: 7201 }).success).toBe(false);
    expect(p.safeParse({ ...ev, lead: { name: 'A', extra: 1 } }).success).toBe(false);
    const lines = Array.from({ length: 201 }, () => ({ from: 'caller', text: 'x' }));
    expect(p.safeParse({ ...ev, transcript: lines }).success).toBe(false);
  });

  it('a call row has a masked caller and no full number field', () => {
    expect(Object.keys(contract.callRowSchema.shape)).not.toContain('from');
    expect(Object.keys(contract.callRowSchema.shape)).not.toContain('phone');
    expect(contract.callsQuerySchema.parse({}).view).toBe('all');
  });
});
