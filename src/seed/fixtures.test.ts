import { publicUserSchema } from '../contract';
import { computeWeek, currentWeekStart, weekDates } from '../domain/roster-rules';
import { describe, expect, it } from 'vitest';
import { assertNoPhone } from '../test/assert-no-phone';
import { extractTags } from '../domain/feed/tags';
import { buildFixtures, type Fixtures } from './fixtures';
import { byKey } from './fixtures/users';
import { referenceAllowed } from '../domain/finance/receipt';

const NOW = new Date('2026-12-10T08:00:00.000Z'); // Thursday
const f: Fixtures = buildFixtures(NOW);

const dates = weekDates(currentWeekStart(NOW));
const blocks = f.settings[0]!.blocks;

function week(key: string) {
  const id = byKey(key)._id.toString();
  const entries = f.rosterEntries
    .filter((e) => e.trainerId.toString() === id)
    .map((e) => ({ ...e, trainerId: id }));
  const r = computeWeek({
    dates,
    trainerIds: [id],
    entries,
    blocks,
    coverRules: f.coverRules,
  });
  return {
    entries,
    minutes: r.trainers[0]!.minutes,
    flags: r.flags.filter((x) => x.type !== 'SHORT_COVER').map((x) => x.type),
  };
}

describe('roster fixtures', () => {
  it('trainer A: 3000 min, OVER_48, one Off day, CUSTOM entries without a shift type', () => {
    const a = week('trainerA');
    expect(a.minutes).toBe(3000);
    expect(a.flags).toEqual(['OVER_48']);
    expect(a.entries.filter((e) => e.shiftCode === 'OFF')).toHaveLength(1);
    const custom = a.entries.filter((e) => e.shiftCode === 'CUSTOM');
    expect(custom).toHaveLength(6);
    expect(custom.every((e) => e.shiftTypeId === null)).toBe(true);
  });

  it('trainer B: 2520 min, NO_WEEKLY_OFF, 7 days', () => {
    const b = week('trainerB');
    expect(b.minutes).toBe(2520);
    expect(b.flags).toEqual(['NO_WEEKLY_OFF']);
    expect(b.entries).toHaveLength(7);
  });

  it('trainer C: 3360 min from 7 Splits, OVER_48 and NO_WEEKLY_OFF', () => {
    const c = week('trainerC');
    expect(c.minutes).toBe(3360);
    expect(c.flags).toEqual(['OVER_48', 'NO_WEEKLY_OFF']);
    expect(c.entries.every((e) => e.shiftCode === 'SPLIT')).toBe(true);
  });

  it('covers Morning, Evening, Split, Off and Custom, and has 5 x 7 entries on one Mon-Sun week', () => {
    const codes = new Set(f.rosterEntries.map((e) => e.shiftCode));
    expect([...codes].sort()).toEqual(['CUSTOM', 'EVENING', 'MORNING', 'OFF', 'SPLIT']);
    expect(f.rosterEntries).toHaveLength(35);
    expect([...new Set(f.rosterEntries.map((e) => e.date))]).toEqual(dates);
    expect(dates[0]).toBe('2026-12-07');
    expect(dates[6]).toBe('2026-12-13');
  });

  it('shift-type entries reference their type and snapshot its segments', () => {
    for (const e of f.rosterEntries.filter((x) => x.shiftCode !== 'CUSTOM')) {
      const type = f.shiftTypes.find((s) => s._id.equals(e.shiftTypeId!))!;
      expect(type.code).toBe(e.shiftCode);
      expect(e.segments).toEqual(type.segments);
    }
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
    const sundayNightUtc = buildFixtures(new Date('2026-12-13T20:00:00.000Z'));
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
    expect(f.reports).toHaveLength(3);
    expect(f.comments).toHaveLength(30);
    expect(f.staffPosts).toHaveLength(1);
  });

  it('channels have slugs and order; captions carry real tags, never #number', () => {
    expect(f.channels.map((c) => c.slug)).toEqual([
      'general',
      'transformations',
      'nutrition',
      'challenges',
    ]);
    expect(f.channels.map((c) => c.order)).toEqual([1, 2, 3, 4]);
    for (const p of f.posts) {
      expect(p.caption).not.toMatch(/#\d/);
      expect(p.tags).toEqual(extractTags(p.caption));
      expect(p.tags.length).toBeGreaterThan(0);
    }
  });

  it('post like counts are derived from real like rows by other members', () => {
    for (const p of f.posts) {
      const likes = f.postLikes.filter((l) => l.postId.equals(p._id));
      expect(likes).toHaveLength(p.likeCount);
      expect(likes.some((l) => l.userId.equals(p.authorId))).toBe(false);
      expect(new Set(likes.map((l) => String(l.userId))).size).toBe(likes.length);
    }
    expect(f.posts.some((p) => p.likeCount === 5)).toBe(true);
  });

  it('comment counts are derived from published comments; replies attach to roots only', () => {
    for (const p of f.posts) {
      const mine = f.comments.filter((c) => c.postId.equals(p._id));
      expect(mine).toHaveLength(p.commentCount);
    }
    expect(f.posts.reduce((a, p) => a + p.commentCount, 0)).toBe(30);
    const roots = f.comments.filter((c) => c.parentId === null);
    expect(roots).toHaveLength(20);
    for (const c of f.comments.filter((x) => x.parentId)) {
      const root = roots.find((r) => r._id.equals(c.parentId!))!;
      expect(root.postId.equals(c.postId)).toBe(true);
      expect(c.authorId.equals(root.authorId)).toBe(false);
    }
    for (const r of roots) {
      expect(r.replyCount).toBe(f.comments.filter((c) => r._id.equals(c.parentId ?? '')).length);
    }
    for (const c of f.comments) {
      const post = f.posts.find((p) => p._id.equals(c.postId))!;
      expect(c.authorId.equals(post.authorId) && c.parentId === null).toBe(false);
      expect(c.body.length).toBeLessThanOrEqual(500);
    }
  });

  it('no comment sits between Rohan and Ishaan; Rohan has one on a post Ishaan can see', () => {
    const [rohan, ishaan] = [byKey('rohan')._id, byKey('ishaan')._id];
    for (const c of f.comments) {
      const post = f.posts.find((p) => p._id.equals(c.postId))!;
      const pair = [c.authorId, post.authorId];
      expect(pair.some((x) => x.equals(rohan)) && pair.some((x) => x.equals(ishaan))).toBe(false);
    }
    const rc = f.comments.find((c) => c.authorId.equals(rohan))!;
    const post = f.posts.find((p) => p._id.equals(rc.postId))!;
    expect(post.authorId.equals(ishaan) || post.authorId.equals(rohan)).toBe(false);
  });

  it('reports carry snapshots: 2 post reports and 1 comment report', () => {
    expect(f.reports.map((r) => r.targetType)).toEqual(['post', 'post', 'comment']);
    for (const r of f.reports) {
      expect(r.status).toBe('open');
      expect(r.snapshot.text.length).toBeGreaterThan(0);
    }
    const c = f.comments.find((x) => x.authorId.equals(f.reports[2]!.snapshot.authorId))!;
    expect(f.reports[2]!.targetId.equals(c._id)).toBe(true);
    expect(f.reports[2]!.snapshot.postId!.equals(c.postId)).toBe(true);
  });

  it('the staff post is the owner in General', () => {
    const p = f.staffPosts[0]!;
    expect(p.authorRole).toBe('owner');
    expect(p.authorId.equals(byKey('owner')._id)).toBe(true);
    expect(p.channelId.equals(f.channels[0]!._id)).toBe(true);
  });

  it('women-only profiles belong to female members', () => {
    for (const p of f.buddyProfiles.filter((x) => x.womenOnly)) {
      expect(f.users.find((u) => u._id.equals(p.memberId))!.gender).toBe('female');
    }
  });

  it('buddy seed follows the PRD enums; Aarav and Kabir are the live pair, Rohan blocked Ishaan', () => {
    const by = (k: string) => f.buddyProfiles.find((x) => x.memberId.equals(byKey(k)._id))!;
    for (const p of f.buddyProfiles) {
      expect(['fat_loss', 'muscle_gain', 'strength', 'general_fitness']).toContain(p.goal);
      expect(['weights', 'cardio', 'functional', 'yoga']).toContain(p.workoutType);
      expect(p.consentVersion).toBe('buddy-v1');
    }
    for (const k of ['aarav', 'kabir']) {
      expect(by(k)).toMatchObject({
        usualSlot: '18:30',
        goal: 'muscle_gain',
        workoutType: 'weights',
        level: 'intermediate',
      });
    }
    expect(by('ishaan')).toMatchObject({
      usualSlot: '07:00',
      goal: 'strength',
      level: 'intermediate',
    });
    expect(f.blocks[0]).toMatchObject({
      blockerId: byKey('rohan')._id,
      blockedId: byKey('ishaan')._id,
    });
    expect(f.users.filter((u) => u.womenOnlyVerifiedAt).map((u) => u.key)).toEqual([
      'diya',
      'meera',
    ]);
  });

  it('challenge story is pinned and expires 24 h after creation', () => {
    const challenge = f.stories.find((s) => s.isChallenge)!;
    expect(challenge.pinned).toBe(true);
    for (const s of f.stories)
      expect(s.expiresAt.getTime() - s.createdAt.getTime()).toBe(24 * 3600_000);
  });

  it('every user has a distinct phone', () => {
    expect(new Set(f.users.map((u) => u.phone)).size).toBe(f.users.length);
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
      JSON.stringify({
        posts: [...f.posts, ...f.staffPosts],
        comments: f.comments,
        stories: f.stories,
        reports: f.reports,
        postLikes: f.postLikes,
        authors,
      }),
    );
    assertNoPhone(payload);
    const text = JSON.stringify(payload);
    for (const u of f.users) expect(text).not.toContain(u.phone.slice(3));
  });
});

describe('member Home fixtures', () => {
  it('check-ins are unique per member and day (one voided extra) and never in the future', () => {
    const live = f.checkIns.filter((c) => !c.voidedAt);
    const keys = new Set(live.map((c) => `${String(c.memberId)}:${c.date}`));
    expect(keys.size).toBe(live.length);
    expect(f.checkIns.filter((c) => c.voidedAt)).toHaveLength(1);
    for (const c of f.checkIns) expect(c.at.getTime()).toBeLessThanOrEqual(NOW.getTime());
    expect(f.checkIns.some((c) => String(c.memberId) === String(byKey('diya')._id))).toBe(false);
  });

  it('Ishaan is the only member out of the ranking', () => {
    expect(f.users.filter((u) => u.rankingOptOut).map((u) => u.key)).toEqual(['ishaan']);
  });

  it('events: HYROX tomorrow with a photo, one cancelled, one past, no contact details', () => {
    expect(f.events.map((e) => [e.title, e.status, e.mediaSeed !== null])).toEqual([
      ['HYROX Bootcamp', 'scheduled', true],
      ['Sunday Mobility Class', 'cancelled', false],
      ['Deadlift Clinic', 'scheduled', false],
    ]);
    expect(f.events[0]).toMatchObject({ date: '2026-12-11', startTime: '06:00', endTime: '07:00' });
    expect(f.events[2]!.endsAt.getTime()).toBeLessThan(NOW.getTime());
    assertNoPhone(f.events);
  });
});

describe('diet fixtures', () => {
  const now = new Date('2026-12-14T07:30:00Z');
  const meals = buildFixtures(now).meals;

  it("Aarav's seed day is 1,000 kcal: breakfast by hand and an AI lunch with a photo", () => {
    const today = meals.filter((m) => m.date === '2026-12-14');
    expect(today.map((m) => [m.slot, m.source, m.totals.kcal, m.photoSeed !== null])).toEqual([
      ['breakfast', 'manual', 350, false],
      ['lunch', 'ai', 650, true],
    ]);
    expect(today.reduce((n, m) => n + m.totals.kcal, 0)).toBe(1000);
  });

  it("has yesterday's dinner, only for Aarav, and none for Diya", () => {
    const y = meals.find((m) => m.date === '2026-12-13')!;
    expect([y.slot, y.totals.kcal]).toEqual(['dinner', 620]);
    expect(meals.every((m) => m.memberId.equals(byKey('aarav')._id))).toBe(true);
  });

  it('consent for Aarav, custom goals for Kabir, no personal data in meals', () => {
    expect(byKey('aarav').dietAiConsent?.version).toBe('diet-ai-v1');
    expect(byKey('kabir').nutritionGoals).toMatchObject({ kcal: 2600, proteinG: 160 });
    expect(byKey('diya').dietAiConsent).toBeUndefined();
    assertNoPhone(JSON.parse(JSON.stringify(meals)));
  });

  it('never dates a meal in the future, even early in the day', () => {
    const early = buildFixtures(new Date('2026-12-14T02:00:00Z')).meals;
    expect(early.every((m) => m.createdAt <= new Date('2026-12-14T02:00:00Z'))).toBe(true);
  });
});

describe('inquiry fixtures (INQ-20)', () => {
  const now = new Date('2026-12-14T07:30:00Z'); // 13:00 IST, Monday
  const inquiries = buildFixtures(now).inquiries;
  const by = (name: string) => inquiries.find((i) => i.name === name)!;

  it('has six inquiries: two open and due, one later, one lost, one enrolled, one match', () => {
    expect(inquiries.map((i) => [i.name, i.status])).toEqual([
      ['Ananya', 'new'],
      ['Karan', 'follow_up'],
      ['Sneha', 'follow_up'],
      ['Vivek', 'lost'],
      ['Aarav', 'enrolled'],
      ['Kabir S.', 'new'],
    ]);
    const due = inquiries.filter(
      (i) => i.open && i.followUpOn! <= new Date('2026-12-14T00:00:00Z'),
    );
    expect(due.map((i) => i.name)).toEqual(['Ananya', 'Karan']);
    expect(by('Ananya').followUpOn).toEqual(new Date('2026-12-14T00:00:00Z'));
    expect(by('Karan').followUpOn).toEqual(new Date('2026-12-12T00:00:00Z'));
    expect(by('Karan').followUps).toHaveLength(2);
    expect(by('Sneha').followUpOn).toEqual(new Date('2026-12-17T00:00:00Z'));
    expect(by('Kabir S.').followUpOn).toEqual(new Date('2026-12-15T00:00:00Z'));
  });

  it('keeps `open` in step with the status and gives every open inquiry a date and a mobile', () => {
    for (const i of inquiries) {
      expect(i.open).toBe(i.status === 'new' || i.status === 'follow_up');
      expect(i.followUpOn !== null).toBe(i.open);
      expect(i.phone !== null).toBe(i.open || i.status === 'lost');
    }
    const phones = inquiries.filter((i) => i.open).map((i) => i.phone);
    expect(new Set(phones).size).toBe(phones.length);
  });

  it("Kabir S. uses seeded member Kabir's mobile; the others are fake +9190001000NN numbers", () => {
    expect(by('Kabir S.').phone).toBe(byKey('kabir').phone);
    for (const i of inquiries.filter((x) => x.name !== 'Kabir S.' && x.phone)) {
      expect(i.phone).toMatch(/^\+9190001000\d\d$/);
    }
  });

  it('lost has a reason and a purge date 180 days out; enrolled is linked with contact cleared', () => {
    const lost = by('Vivek');
    expect(lost).toMatchObject({ lostReason: 'price', followUpOn: null });
    expect(lost.purgeAt!.getTime() - lost.closedAt!.getTime()).toBe(180 * 86_400_000);
    const enrolled = by('Aarav');
    expect(enrolled.userId).toEqual(byKey('aarav')._id);
    expect(enrolled).toMatchObject({ phone: null, email: null, gender: null, dateOfBirth: null });
    expect(enrolled.purgeAt).toBeNull();
  });

  it('is dated relative to the seed day', () => {
    const later = buildFixtures(new Date('2027-01-20T07:30:00Z')).inquiries;
    expect(later[0]!.followUpOn).toEqual(new Date('2027-01-20T00:00:00Z'));
    expect(later[1]!.followUpOn).toEqual(new Date('2027-01-18T00:00:00Z'));
  });
});

describe('finance fixtures (X-04 phase A)', () => {
  const fin = buildFixtures(new Date('2026-12-14T07:30:00Z')).finance;
  const today = '2026-12-14';

  it('has two modes with default plan and batch, seven plans, four batches and three offers', () => {
    expect(fin.modes.map((m) => m.name)).toEqual(['Gym', 'Pilates']);
    expect(fin.plans).toHaveLength(7);
    expect(fin.batches).toHaveLength(4);
    expect(fin.offers.map((o) => [o.name, o.active])).toEqual([
      ['New Year 10%', true],
      ['Flat ₹500 off annual', true],
      ['Monsoon 15%', false],
    ]);
    for (const m of fin.modes) {
      expect(fin.plans.some((p) => p.modeId.equals(m._id))).toBe(true);
    }
  });

  it('dates the memberships so Aarav ends in 7 days, Meera 3 days ago and Rohan 40 days ago', () => {
    const endOf = (key: string) =>
      fin.memberships
        .filter((m) => m.memberId.equals(byKey(key)._id))
        .map((m) => m.endDate)
        .sort()
        .at(-1);
    expect(endOf('aarav')).toBe('2026-12-21');
    expect(endOf('meera')).toBe('2026-12-11');
    expect(endOf('rohan')).toBe('2026-11-04');
    expect(fin.memberships.some((m) => m.memberId.equals(byKey('ishaan')._id))).toBe(false);
    expect(fin.memberships.filter((m) => m.source === 'migrated')).toHaveLength(1);
    expect(today).toBe('2026-12-14');
  });

  it('keeps paidPaise equal to the live payments and leaves Diya owing 5,000', () => {
    for (const m of fin.memberships) {
      const live = fin.payments
        .filter((p) => p.membershipId.equals(m._id) && !p.voidedAt)
        .reduce((s, p) => s + p.amountPaise, 0);
      expect(m.paidPaise).toBe(live);
    }
    const owed = fin.memberships
      .filter((m) => m.memberId.equals(byKey('diya')._id))
      .reduce((s, m) => s + m.pricePaise - m.priorPaidPaise - m.paidPaise, 0);
    expect(owed).toBe(500_000);
  });

  it('numbers receipts per financial year in date order, with the counter at the last number', () => {
    const live = [...fin.payments].sort((a, b) => a.receivedOn.localeCompare(b.receivedOn));
    const byFy = new Map<string, string[]>();
    for (const p of live) {
      const fy = p.receiptNo.split('/')[1]!;
      byFy.set(fy, [...(byFy.get(fy) ?? []), p.receiptNo]);
    }
    for (const [fy, nos] of byFy) {
      expect(nos.map((n) => Number(n.split('/')[2]))).toEqual(nos.map((_, i) => i + 1));
      expect(fin.counters.find((c) => c._id === `receipt:${fy}`)?.seq).toBe(nos.length);
    }
    expect(fin.payments.filter((p) => p.voidedAt)).toHaveLength(1);
    expect(fin.payments.find((p) => p.voidedAt)?.voidReason).toBeTruthy();
  });

  it('only uses references the API would accept', () => {
    for (const p of fin.payments)
      expect(p.reference === null || referenceAllowed(p.reference)).toBe(true);
    expect(fin.businessSettings[0]?.trainerClientLimit).toBe(25);
  });
});

describe('renewal reminder fixtures (X-04 phase B)', () => {
  const fin = buildFixtures(new Date('2026-12-14T07:30:00Z')).finance;
  const meera = byKey('meera')._id;

  it('records the 7-day, 3-day and end-date reminders of Meera as sent, with no outside message', () => {
    expect(fin.renewalReminders.map((r) => [r.stage, r.status, r.message])).toEqual([
      ['d7', 'sent', 'not_configured'],
      ['d3', 'sent', 'not_configured'],
      ['d0', 'sent', 'not_configured'],
    ]);
    const membership = fin.memberships.find((m) => m.memberId.equals(meera))!;
    for (const r of fin.renewalReminders) {
      expect(r.memberId.equals(meera)).toBe(true);
      expect(r.membershipId.equals(membership._id)).toBe(true);
    }
    // Each reminder points at a notification that exists, for Meera, with the plan and end date only.
    for (const r of fin.renewalReminders) {
      const n = fin.notifications.find((x) => x._id.equals(r.notificationId))!;
      expect(n.userId.equals(meera)).toBe(true);
      expect(n.type).toBe('renewal_reminder');
      expect(n.payload).toEqual({
        membershipId: String(membership._id),
        stage: r.stage,
        endDate: membership.endDate,
        planName: 'Pilates 1 month',
      });
      expect(n.createdAt).toEqual(r.at);
    }
    expect(fin.notifications.map((n) => n.readAt !== null)).toEqual([true, true, false]);
  });

  it('leaves Aarav with none, so the first sweep sends his 7-day reminder', () => {
    const aarav = byKey('aarav')._id;
    expect(fin.renewalReminders.some((r) => r.memberId.equals(aarav))).toBe(false);
    expect(fin.notifications.some((n) => n.userId.equals(aarav))).toBe(false);
  });

  it('dates the reminders relative to the seed day', () => {
    const later = buildFixtures(new Date('2027-02-20T07:30:00Z')).finance;
    expect(later.renewalReminders.map((r) => r.at.toISOString().slice(0, 10))).toEqual([
      '2027-02-10',
      '2027-02-14',
      '2027-02-17',
    ]);
  });
});

describe('expense fixtures (X-04 phase C)', () => {
  const seed = (iso: string) => buildFixtures(new Date(iso)).finance.expenses;
  const exp = seed('2026-12-14T07:30:00Z');

  it('has 19 rows over six months, one void with a reason, and every category the report needs', () => {
    expect(exp).toHaveLength(19);
    expect(exp.filter((e) => e.voidedAt)).toHaveLength(1);
    expect(exp.find((e) => e.voidedAt)?.voidReason).toBe('Entered twice');
    const live = exp.filter((e) => !e.voidedAt);
    expect(live).toHaveLength(18);
    expect(live.filter((e) => e.category === 'rent').map((e) => e.date)).toEqual([
      '2026-07-01',
      '2026-08-01',
      '2026-09-01',
      '2026-10-01',
      '2026-11-01',
      '2026-12-01',
    ]);
    expect(new Set(live.map((e) => e.category))).toEqual(
      new Set(['rent', 'salaries', 'utilities', 'equipment', 'marketing']),
    );
  });

  it('tags marketing with a channel and campaign for the leads report, and nothing else', () => {
    for (const e of exp) {
      if (e.category === 'marketing') expect(e.channel).not.toBeNull();
      else expect([e.channel, e.campaign, e.campaignKey]).toEqual([null, null, null]);
    }
    const meta = exp.filter((e) => e.channel === 'meta_ads');
    expect(meta.map((e) => [e.campaignKey, e.date.slice(0, 7), e.amountPaise])).toEqual([
      ['new year transformation', '2026-11', 1500000],
      ['pilates launch', '2026-11', 800000],
      ['new year transformation', '2026-12', 1200000],
    ]);
    expect(exp.filter((e) => e.category === 'marketing' && !e.campaign)).toHaveLength(1);
  });

  it('uses whole positive paise, unique client ids and no date after the seed day, on any seed day', () => {
    for (const iso of ['2026-12-14T07:30:00Z', '2027-03-01T07:30:00Z', '2027-01-01T20:00:00Z']) {
      const rows = seed(iso);
      const today = new Date(new Date(iso).getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
      for (const e of rows) {
        expect(Number.isInteger(e.amountPaise) && e.amountPaise > 0).toBe(true);
        expect(e.date <= today).toBe(true);
      }
      expect(new Set(rows.map((e) => e.clientId)).size).toBe(rows.length);
    }
  });
});

describe('team fixtures (X-04 phase E)', () => {
  const seed = (iso: string) => buildFixtures(new Date(iso)).team;
  const team = seed('2026-12-14T07:30:00Z'); // 13:00 IST on Monday 14 December

  it("has a target for each of the seven KPIs, in the seed day's month", () => {
    expect(team.kpiTargets.map((t) => t.kpi)).toEqual([
      'revenue',
      'new_members',
      'renewal_rate',
      'active_members',
      'avg_daily_checkins',
      'lead_conversion',
      'collection_rate',
    ]);
    expect(new Set(team.kpiTargets.map((t) => t.month))).toEqual(new Set(['2026-12']));
    expect(team.kpiTargets.find((t) => t.kpi === 'revenue')!.value).toBe(20000000);
  });

  it('gives Priya and Rahul the planned staff targets, with a custom one carrying progress', () => {
    const rows = team.staffTargets.map((t) => [
      String(t.staffId) === String(byKey('admin')._id) ? 'Priya' : 'Rahul',
      t.metric,
      t.target,
      t.manualProgress,
    ]);
    expect(rows).toEqual([
      ['Priya', 'memberships_sold', 10, 0],
      ['Priya', 'collections', 15000000, 0],
      ['Rahul', 'active_clients', 20, 0],
      ['Rahul', 'custom', 5, 2],
    ]);
    expect(team.staffTargets.find((t) => t.metric === 'custom')).toMatchObject({
      label: 'PT upsells',
      labelKey: 'pt upsells',
    });
    for (const t of team.staffTargets) {
      expect(t.labelKey === '' || t.metric === 'custom').toBe(true);
    }
  });

  it('has five tasks across Plan, In progress and Done for Priya, Rahul and Neha, one overdue', () => {
    expect(team.tasks).toHaveLength(5);
    expect(new Set(team.tasks.map((t) => t.status))).toEqual(
      new Set(['plan', 'in_progress', 'done']),
    );
    const assignees = new Set(team.tasks.map((t) => String(t.assigneeId)));
    expect(assignees).toEqual(
      new Set([byKey('admin')._id, byKey('trainerA')._id, byKey('trainerB')._id].map(String)),
    );
    const overdue = team.tasks.filter(
      (t) => t.status !== 'done' && t.dueOn && t.dueOn < '2026-12-14',
    );
    expect(overdue).toHaveLength(1);
    expect(team.tasks.filter((t) => t.status === 'done').every((t) => t.doneAt)).toBe(true);
    expect(team.tasks.filter((t) => t.status !== 'done').every((t) => !t.doneAt)).toBe(true);
    expect(new Set(team.tasks.map((t) => t.clientId)).size).toBe(5);
  });

  it('dates everything from the seed day, so a reseed next month moves with it', () => {
    const later = seed('2027-02-20T07:30:00Z');
    expect(new Set(later.kpiTargets.map((t) => t.month))).toEqual(new Set(['2027-02']));
    expect(
      later.tasks.filter((t) => t.status !== 'done' && t.dueOn && t.dueOn < '2027-02-20'),
    ).toHaveLength(1);
    // IST, not UTC: 23:30 UTC on 31 January is already February in India.
    expect(new Set(seed('2027-01-31T23:30:00Z').staffTargets.map((t) => t.month))).toEqual(
      new Set(['2027-02']),
    );
  });

  it('holds no phone number or email', () => {
    assertNoPhone(JSON.parse(JSON.stringify(team)));
  });
});
