import { describe, expect, it } from 'vitest';
import { ABSENCE_ALERT_MAX_DAYS, absence, alertDecision, coverageStart } from './rules';

const view = (lastVisit: string | null, today: string, cover = '2026-11-01') =>
  absence({ lastVisit, coverageStart: cover, today });

describe('absence (RB-30)', () => {
  it('last visit D, today D+3 is 2 days away (not away); D+4 is 3 (away)', () => {
    expect(view('2026-12-10', '2026-12-13')).toMatchObject({ daysAway: 2, away: false });
    expect(view('2026-12-10', '2026-12-14')).toMatchObject({
      daysAway: 3,
      away: true,
      anchorDate: '2026-12-11',
    });
  });

  it('a visit today or yesterday is 0 days away', () => {
    expect(view('2026-12-14', '2026-12-14')).toMatchObject({ daysAway: 0, away: false });
    expect(view('2026-12-13', '2026-12-14')).toMatchObject({ daysAway: 0, away: false });
  });

  it('crosses a month and year end', () => {
    expect(view('2026-12-29', '2027-01-02')).toMatchObject({ daysAway: 3, away: true });
  });

  it('a visit before the cover began counts from the cover start', () => {
    expect(view('2026-10-01', '2026-11-05', '2026-11-01')).toMatchObject({
      daysAway: 4,
      anchorDate: '2026-11-01',
    });
  });
});

describe('coverageStart (RB-31)', () => {
  const m = (startDate: string, endDate: string) => ({ startDate, endDate });

  it('is null with no membership active today (expired, upcoming or none)', () => {
    expect(coverageStart([], '2026-12-18')).toBeNull();
    expect(coverageStart([m('2026-09-01', '2026-11-30')], '2026-12-18')).toBeNull();
    expect(coverageStart([m('2026-12-19', '2027-02-18')], '2026-12-18')).toBeNull();
  });

  it('is the start of the active membership, and today is inclusive at both ends', () => {
    expect(coverageStart([m('2026-12-01', '2026-12-31')], '2026-12-01')).toBe('2026-12-01');
    expect(coverageStart([m('2026-12-01', '2026-12-31')], '2026-12-31')).toBe('2026-12-01');
  });

  it('a seamless renewal keeps the earlier start, through a whole chain', () => {
    const chain = [
      m('2026-06-01', '2026-08-31'),
      m('2026-09-01', '2026-11-30'),
      m('2026-12-01', '2027-02-28'),
    ];
    expect(coverageStart(chain, '2026-12-18')).toBe('2026-06-01');
  });

  it('a renewal after a gap restarts the cover', () => {
    const gap = [m('2026-06-01', '2026-08-31'), m('2026-09-02', '2026-11-30')];
    expect(coverageStart(gap, '2026-10-01')).toBe('2026-09-02');
  });

  it('an overlapping earlier membership joins the cover', () => {
    const over = [m('2026-09-01', '2026-12-05'), m('2026-12-01', '2027-02-28')];
    expect(coverageStart(over, '2026-12-18')).toBe('2026-09-01');
  });

  it('an upcoming membership does not move the start', () => {
    const list = [m('2026-12-01', '2026-12-31'), m('2027-01-01', '2027-03-31')];
    expect(coverageStart(list, '2026-12-18')).toBe('2026-12-01');
  });
});

describe('alertDecision', () => {
  it('sends from 3 to 7 days away and skips anything later', () => {
    expect(ABSENCE_ALERT_MAX_DAYS).toBe(7);
    expect(alertDecision(3)).toBe('send');
    expect(alertDecision(7)).toBe('send');
    expect(alertDecision(8)).toBe('skip');
    expect(alertDecision(2)).toBe('skip');
  });
});
