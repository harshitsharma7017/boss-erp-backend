import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from './settings';
import { NOTIFICATION_EVENT_TYPES } from './notifications';

describe('domain constants', () => {
  it('default cover is 3 weekdays and 2 on Sunday', () => {
    expect(DEFAULT_SETTINGS.coverRequired).toEqual({ WEEKDAY: 3, SUNDAY: 2 });
    expect(DEFAULT_SETTINGS.graceMinutes).toBe(0);
  });

  it('lists the seven notification events', () => {
    expect(NOTIFICATION_EVENT_TYPES).toHaveLength(7);
  });
});
