import { describe, expect, it } from 'vitest';
import { todayIst } from '../roster-rules/week';
import {
  InquiryClosedError,
  INQUIRY_LOST_RETENTION_DAYS,
  dueState,
  firstWord,
  followUpDateAllowed,
  isOpen,
  purgeAtFor,
  searchFilter,
  statusFields,
  statusAfterFollowUp,
} from './rules';

describe('IST boundary', () => {
  // IST is UTC+5:30, so the date rolls over at 18:30Z.
  const before = todayIst(new Date('2026-12-16T18:29:00Z'));
  const after = todayIst(new Date('2026-12-16T18:31:00Z'));

  it('flips today at 18:30Z', () => {
    expect(before).toBe('2026-12-16');
    expect(after).toBe('2026-12-17');
  });

  it('dueState: today and overdue at the edge, future is null', () => {
    expect(dueState('2026-12-16', 'new', before)).toBe('today');
    expect(dueState('2026-12-16', 'new', after)).toBe('overdue');
    expect(dueState('2026-12-17', 'follow_up', before)).toBeNull();
    expect(dueState('2026-12-17', 'follow_up', after)).toBe('today');
  });

  it('dueState is null for closed inquiries and a missing date', () => {
    expect(dueState('2026-12-01', 'lost', after)).toBeNull();
    expect(dueState('2026-12-01', 'enrolled', after)).toBeNull();
    expect(dueState(null, 'new', after)).toBeNull();
  });

  it('followUpDateAllowed: today to 365 days ahead', () => {
    expect(followUpDateAllowed('2026-12-16', before)).toBe(true);
    expect(followUpDateAllowed('2026-12-16', after)).toBe(false);
    expect(followUpDateAllowed('2026-12-15', before)).toBe(false);
    expect(followUpDateAllowed('2027-12-16', before)).toBe(true);
    expect(followUpDateAllowed('2027-12-17', before)).toBe(false);
    expect(followUpDateAllowed('2027-12-17', after)).toBe(true);
  });
});

describe('transitions', () => {
  it('new becomes follow_up, follow_up stays, closed throws', () => {
    expect(statusAfterFollowUp('new')).toBe('follow_up');
    expect(statusAfterFollowUp('follow_up')).toBe('follow_up');
    expect(() => statusAfterFollowUp('lost')).toThrow(InquiryClosedError);
    expect(() => statusAfterFollowUp('enrolled')).toThrow(InquiryClosedError);
  });

  it('isOpen is true only for new and follow_up', () => {
    expect(['new', 'follow_up', 'enrolled', 'lost'].map((s) => isOpen(s as 'new'))).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});

describe('statusFields', () => {
  it('returns open true only for new and follow_up', () => {
    expect(statusFields('new')).toEqual({ status: 'new', open: true });
    expect(statusFields('follow_up')).toEqual({ status: 'follow_up', open: true });
    expect(statusFields('enrolled')).toEqual({ status: 'enrolled', open: false });
    expect(statusFields('lost')).toEqual({ status: 'lost', open: false });
  });
});

describe('purgeAtFor', () => {
  const closedAt = new Date('2026-12-16T10:00:00Z');
  it('is closedAt + 180 days for lost and null otherwise', () => {
    expect(INQUIRY_LOST_RETENTION_DAYS).toBe(180);
    expect(purgeAtFor('lost', closedAt)).toEqual(new Date('2027-06-14T10:00:00Z'));
    expect(purgeAtFor('enrolled', closedAt)).toBeNull();
    expect(purgeAtFor('new', closedAt)).toBeNull();
  });
});

describe('searchFilter', () => {
  it('digits search the mobile (contains)', () => {
    expect(searchFilter('0001')).toEqual({ phone: { $regex: '0001' } });
    expect(searchFilter('+91 90001-0001')).toEqual({ phone: { $regex: '91900010001' } });
  });
  it('fewer than 4 digits or mixed text search the name', () => {
    expect(searchFilter('123')).toEqual({ name: { $regex: '123', $options: 'i' } });
    expect(searchFilter('kar')).toEqual({ name: { $regex: 'kar', $options: 'i' } });
    expect(searchFilter('Kabir 2')).toEqual({ name: { $regex: 'Kabir 2', $options: 'i' } });
  });
  it('escapes regex characters', () => {
    const f = searchFilter('.*(a)') as { name: { $regex: string } };
    expect(f.name.$regex).toBe('\\.\\*\\(a\\)');
    expect(new RegExp(f.name.$regex, 'i').test('xyz')).toBe(false);
  });
});

describe('firstWord', () => {
  it('takes the first word', () => {
    expect(firstWord('  Kabir  S. ')).toBe('Kabir');
  });
});
