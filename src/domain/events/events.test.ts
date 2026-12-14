import { describe, expect, it } from 'vitest';
import { istInstant } from '../attendance';
import { editBlocked, validateEventInput } from './rules';

const now = istInstant('2026-12-14', '10:00');
const ok = {
  title: 'HYROX Bootcamp',
  description: 'Bring water',
  location: 'Boss Gandhipark',
  date: '2026-12-15',
  startTime: '06:00',
  endTime: '07:00',
};

describe('validateEventInput (E-01)', () => {
  it('accepts a future single-day event', () => {
    expect(validateEventInput(ok, now, { checkPast: true })).toBeNull();
  });

  it('rejects end before or at start (no overnight events)', () => {
    expect(validateEventInput({ ...ok, endTime: '06:00' }, now, { checkPast: true })).toBe(
      'event_time_invalid',
    );
    expect(
      validateEventInput({ ...ok, startTime: '23:00', endTime: '01:00' }, now, { checkPast: true }),
    ).toBe('event_time_invalid');
  });

  it('rejects a start in the past only when asked', () => {
    const past = { ...ok, date: '2026-12-14', startTime: '09:30', endTime: '11:00' };
    expect(validateEventInput(past, now, { checkPast: true })).toBe('event_in_past');
    expect(validateEventInput(past, now, { checkPast: false })).toBeNull();
  });

  it('rejects contact details in title, description or location', () => {
    for (const field of ['title', 'description', 'location'] as const) {
      expect(
        validateEventInput({ ...ok, [field]: 'Call 9876543210' }, now, { checkPast: true }),
      ).toBe('event_contact_info');
    }
  });
});

describe('editBlocked (E-05)', () => {
  it('blocks cancelled and ended events', () => {
    const endsAt = istInstant('2026-12-15', '07:00');
    expect(editBlocked({ status: 'scheduled', endsAt }, now)).toBeNull();
    expect(editBlocked({ status: 'cancelled', endsAt }, now)).toBe('event_cancelled');
    expect(editBlocked({ status: 'scheduled', endsAt: now }, now)).toBe('event_ended');
  });
});
