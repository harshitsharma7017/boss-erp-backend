import { describe, expect, it } from 'vitest';
import { WHATSAPP_TEMPLATES, buildWhatsAppTemplate, cleanParam, isWhatsAppType } from './whatsapp';

const DATE = /^Tue,? 5 Jan 2027$/;
const shift = (over: object = {}) =>
  buildWhatsAppTemplate('shift_changed', {
    cause: 'roster_edit',
    date: '2027-01-05',
    shiftCode: 'MORNING',
    segments: [{ start: '06:00', end: '12:00' }],
    ...over,
  });
const decision = (type: string, over: object = {}) =>
  buildWhatsAppTemplate(type, {
    requestId: 'r1',
    requestType: 'day_off',
    date: '2027-01-05',
    note: 'private note from staff',
    ...over,
  });
const renewal = (stage: string, planName = 'Gym 3 months') =>
  buildWhatsAppTemplate('renewal_reminder', {
    membershipId: 'm1',
    stage,
    endDate: '2027-01-05',
    planName,
  });

describe('WhatsApp templates', () => {
  it('WA-03: only the four types go out', () => {
    for (const t of ['shift_changed', 'request_approved', 'request_declined', 'renewal_reminder']) {
      expect(isWhatsAppType(t)).toBe(true);
    }
    expect(isWhatsAppType('level_up')).toBe(false);
    expect(() => buildWhatsAppTemplate('level_up', { level: 2 })).toThrow();
  });

  it('WA-05: no body starts or ends with a variable, and examples match the variables', () => {
    for (const [key, t] of Object.entries(WHATSAPP_TEMPLATES)) {
      expect(t.name).toBe(key);
      expect(t.body).not.toMatch(/^\s*\{\{|\}\}\s*$/);
      expect(t.body.match(/\{\{\d\}\}/g)).toHaveLength(t.example.length);
    }
  });

  it('WA-05: shift changes, every shape and cause', () => {
    expect(shift().name).toBe('boss_shift_changed');
    expect(shift().params[0]).toMatch(DATE);
    expect(shift().params[1]).toBe('06:00 to 12:00');
    expect(shift({ cause: 'request', shiftCode: 'OFF', segments: [] }).params[1]).toBe('Day off');
    expect(shift({ shiftCode: null, segments: [] }).params[1]).toBe('No shift assigned');
    const split = [
      { start: '06:00', end: '10:00' },
      { start: '17:00', end: '21:00' },
    ];
    expect(shift({ segments: split }).params[1]).toBe('06:00 to 10:00 and 17:00 to 21:00');
    expect(shift({ cause: 'shift_type' }).params[0]).toMatch(
      /^Morning days from Tue,? 5 Jan 2027$/,
    );
  });

  it('WA-05: decisions never carry the note', () => {
    const approved = decision('request_approved');
    expect(approved.name).toBe('boss_request_decided');
    expect(approved.params).toEqual(['day-off', expect.stringMatching(DATE), 'approved']);
    const declined = decision('request_declined', { requestType: 'swap' });
    expect(declined.params).toEqual(['swap', expect.stringMatching(DATE), 'declined']);
    expect(JSON.stringify([approved, declined])).not.toContain('private note');
  });

  it('WA-05: renewal stages pick ending or ended', () => {
    for (const stage of ['d7', 'd3', 'd0']) {
      expect(renewal(stage).name).toBe('boss_membership_ending');
    }
    expect(renewal('overdue').name).toBe('boss_membership_ended');
    expect(renewal('d7').params).toEqual(['Gym 3 months', expect.stringMatching(DATE)]);
  });

  it('WA-05: params are one line, non-empty and capped', () => {
    expect(renewal('d7', 'Gym\n\t  plan\u0000x').params[0]).toBe('Gym plan x');
    expect(renewal('d7', '  \n ').params[0]).toBe('-');
    expect(renewal('d7', 'a'.repeat(200)).params[0]).toHaveLength(60);
    expect(cleanParam('😀'.repeat(5), 2)).toBe('😀😀');
  });

  it('throws on a bad payload', () => {
    expect(() => buildWhatsAppTemplate('shift_changed', { cause: 'x' })).toThrow();
  });
});
