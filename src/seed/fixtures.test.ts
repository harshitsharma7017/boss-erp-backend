import { publicUserSchema, type Segment } from '@boss/shared';
import { describe, expect, it } from 'vitest';
import { assertNoPhone } from '../test/assert-no-phone';
import { buildFixtures, type Fixtures } from './fixtures';
import { byKey } from './fixtures/users';

const NOW = new Date('2026-12-10T08:00:00.000Z'); // Thursday
const f: Fixtures = buildFixtures('http://localhost:4000/media/seed', NOW);

// Test-only helper (not a rules engine): hours from segments.
const mins = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return h! * 60 + m!;
};
const hours = (segments: Segment[]) =>
  segments.reduce((sum, s) => sum + mins(s.end) - mins(s.start), 0) / 60;

function trainerWeek(key: string) {
  const id = byKey(key)._id.toString();
  return f.rosterEntries
    .filter((e) => e.trainerId.toString() === id)
    .map((e) => {
      const type = f.shiftTypes.find((s) => s._id.equals(e.shiftTypeId))!;
      return { entry: e, type, segments: e.overrideSegments ?? type.segments };
    });
}
const totalHours = (key: string) => trainerWeek(key).reduce((s, d) => s + hours(d.segments), 0);
const offDays = (key: string) => trainerWeek(key).filter((d) => d.type.code === 'OFF').length;

describe('roster fixtures', () => {
  it('trainer A: 50 h, exactly one Off day, uses override segments', () => {
    expect(totalHours('trainerA')).toBe(50);
    expect(offDays('trainerA')).toBe(1);
    expect(trainerWeek('trainerA').some((d) => d.entry.overrideSegments)).toBe(true);
  });

  it('trainer B: 42 h, no Off day, 7 days', () => {
    expect(totalHours('trainerB')).toBe(42);
    expect(offDays('trainerB')).toBe(0);
    expect(trainerWeek('trainerB')).toHaveLength(7);
  });

  it('trainer C: 56 h from 7 Splits', () => {
    expect(totalHours('trainerC')).toBe(56);
    expect(trainerWeek('trainerC').every((d) => d.type.code === 'SPLIT')).toBe(true);
  });

  it('covers Morning, Evening, Split and Off, and has 5 x 7 entries on one Mon-Sun week', () => {
    const codes = new Set(
      f.rosterEntries.map((e) => f.shiftTypes.find((s) => s._id.equals(e.shiftTypeId))!.code),
    );
    expect([...codes].sort()).toEqual(['EVENING', 'MORNING', 'OFF', 'SPLIT']);
    expect(f.rosterEntries).toHaveLength(35);
    const dates = [...new Set(f.rosterEntries.map((e) => e.date))];
    expect(dates).toEqual([
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
    ]);
  });

  it('entries snapshot their segments', () => {
    for (const e of f.rosterEntries)
      expect(e.segments.length).toBe(
        (e.overrideSegments ?? f.shiftTypes.find((s) => s._id.equals(e.shiftTypeId))!.segments)
          .length,
      );
  });

  it('cover rules: 3 weekday, 2 Sunday; settings defaults', () => {
    expect(
      f.coverRules.filter((r) => r.dayType === 'WEEKDAY').every((r) => r.requiredCount === 3),
    ).toBe(true);
    expect(
      f.coverRules.filter((r) => r.dayType === 'SUNDAY').every((r) => r.requiredCount === 2),
    ).toBe(true);
    expect(f.settings[0]!.graceMinutes).toBe(0);
  });

  it('week computation uses Asia/Kolkata (Sunday 23:00 UTC is already Monday in IST)', () => {
    const sundayNightUtc = buildFixtures('x', new Date('2026-12-13T20:00:00.000Z'));
    expect(sundayNightUtc.rosterEntries[0]!.date).toBe('2026-12-14');
  });
});

describe('buddy and feed fixtures', () => {
  it('has the expected counts', () => {
    expect(f.users.filter((u) => u.role === 'trainer')).toHaveLength(5);
    expect(f.users.filter((u) => u.role === 'member')).toHaveLength(6);
    expect(f.buddyProfiles).toHaveLength(6);
    expect(f.buddyProfiles.filter((p) => p.womenOnly)).toHaveLength(2);
    expect(f.blocks).toHaveLength(1);
    expect(f.posts).toHaveLength(120);
    expect(f.stories).toHaveLength(10);
    expect(f.stories.filter((s) => s.isChallenge)).toHaveLength(1);
    expect(f.reports).toHaveLength(2);
  });

  it('women-only profiles belong to female members', () => {
    for (const p of f.buddyProfiles.filter((x) => x.womenOnly)) {
      expect(f.users.find((u) => u._id.equals(p.memberId))!.gender).toBe('female');
    }
  });

  it('challenge story is pinned and expires 24 h after creation', () => {
    const challenge = f.stories.find((s) => s.isChallenge)!;
    expect(challenge.pinned).toBe(true);
    for (const s of f.stories)
      expect(s.expiresAt.getTime() - s.createdAt.getTime()).toBe(24 * 3600_000);
  });

  it('every phone is a fake +9190000000xx number', () => {
    for (const u of f.users) expect(u.phone).toMatch(/^\+91900000\d{4}$/);
  });

  it('no seeded phone appears in feed fixtures or their author projections', () => {
    const authorIds = new Set(
      [...f.posts.map((p) => p.authorId), ...f.stories.map((s) => s.authorId)].map(String),
    );
    const authors = f.users
      .filter((u) => authorIds.has(u._id.toString()))
      .map((u) =>
        publicUserSchema.parse({ id: u._id.toString(), firstName: u.firstName, role: u.role }),
      );
    const payload = JSON.parse(
      JSON.stringify({ posts: f.posts, stories: f.stories, reports: f.reports, authors }),
    );
    assertNoPhone(payload);
    const text = JSON.stringify(payload);
    for (const u of f.users) expect(text).not.toContain(u.phone.slice(3));
  });
});
