import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  DEFAULT_SHIFT_SEGMENTS,
  NOTIFICATION_EVENT_TYPES,
  ROLES,
  SHIFT_CODES,
  otpVerifySchema,
  phoneSchema,
  publicUserSchema,
} from './index';

const minutes = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

describe('constants', () => {
  it('has four roles and four shift codes', () => {
    expect(ROLES).toEqual(['owner', 'admin', 'trainer', 'member']);
    expect(SHIFT_CODES).toEqual(['MORNING', 'EVENING', 'SPLIT', 'OFF']);
  });

  it('split is 8 hours (decision 1)', () => {
    const total = DEFAULT_SHIFT_SEGMENTS.SPLIT.reduce(
      (sum, s) => sum + minutes(s.end) - minutes(s.start),
      0,
    );
    expect(total / 60).toBe(8);
    expect(DEFAULT_SHIFT_SEGMENTS.OFF).toEqual([]);
  });

  it('default cover is 3 weekdays and 2 on Sunday', () => {
    expect(DEFAULT_SETTINGS.coverRequired).toEqual({ WEEKDAY: 3, SUNDAY: 2 });
    expect(DEFAULT_SETTINGS.graceMinutes).toBe(0);
  });

  it('lists the seven notification events', () => {
    expect(NOTIFICATION_EVENT_TYPES).toHaveLength(7);
  });
});

describe('schemas', () => {
  it('accepts Indian E.164 phones only', () => {
    expect(phoneSchema.safeParse('+919000000001').success).toBe(true);
    expect(phoneSchema.safeParse('9000000001').success).toBe(false);
    expect(phoneSchema.safeParse('+911234567890').success).toBe(false);
    expect(phoneSchema.safeParse('+14155550100').success).toBe(false);
  });

  it('requires a 6-digit code', () => {
    expect(otpVerifySchema.safeParse({ phone: '+919000000001', code: '123456' }).success).toBe(
      true,
    );
    expect(otpVerifySchema.safeParse({ phone: '+919000000001', code: '12345' }).success).toBe(
      false,
    );
    expect(otpVerifySchema.safeParse({ phone: '+919000000001', code: 'abcdef' }).success).toBe(
      false,
    );
  });

  it('publicUserSchema strips phone and extra fields', () => {
    const parsed = publicUserSchema.parse({
      id: '1',
      firstName: 'Asha',
      role: 'member',
      phone: '+919000000001',
    });
    expect(parsed).toEqual({ id: '1', firstName: 'Asha', role: 'member' });
  });
});
