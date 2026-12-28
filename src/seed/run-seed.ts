import mongoose, { Types } from 'mongoose';
import { runInGym, runSystem } from '../lib/gym-context';
import { Gym } from '../models/gym';
import { carryReceiptCounters } from '../services/gyms/migrate';
import type { MediaKind } from '../contract';
import { hashPassword } from '../lib/password';
import { CoverRule } from '../models/cover-rule';
import { CheckIn } from '../models/check-in';
import { CheckInStats } from '../models/check-in-stats';
import { GymEventModel } from '../models/event';
import { Batch } from '../models/batch';
import { BusinessSettings } from '../models/business-settings';
import { Counter } from '../models/counter';
import { Inquiry } from '../models/inquiry';
import { LeadMonthStat } from '../models/lead-month-stat';
import { Membership } from '../models/membership';
import { Mode } from '../models/mode';
import { Offer } from '../models/offer';
import { Payment } from '../models/payment';
import { Plan } from '../models/plan';
import { Expense } from '../models/expense';
import { KpiTarget } from '../models/kpi-target';
import { StaffTarget } from '../models/staff-target';
import { StaffTask } from '../models/staff-task';
import { RenewalContact } from '../models/renewal-contact';
import { RenewalReminder } from '../models/renewal-reminder';
import { TrainerAssignment } from '../models/trainer-assignment';
import { recomputeAllStats } from '../services/checkins/stats';
import { rebuildLeadStats } from '../services/leads/lead-stats';
import { Attendance } from '../models/attendance';
import { Block } from '../models/block';
import { BuddyInvite } from '../models/buddy-invite';
import { BuddyMatch } from '../models/buddy-match';
import { BuddyProfile } from '../models/buddy-profile';
import { BuddySkip } from '../models/buddy-skip';
import { Channel } from '../models/channel';
import { DietAiUsage } from '../models/diet-ai-usage';
import { MealLog } from '../models/meal-log';
import { Media } from '../models/media';
import { Notification } from '../models/notification';
import { Post } from '../models/post';
import { PostLike } from '../models/post-like';
import { PushSubscription } from '../models/push-subscription';
import { Report } from '../models/report';
import { Request } from '../models/request';
import { RosterEntry } from '../models/roster-entry';
import { SavedPost } from '../models/saved-post';
import { Settings } from '../models/settings';
import { ShiftType } from '../models/shift-type';
import { Comment } from '../models/comment';
import { StoryView } from '../models/story-view';
import { Story } from '../models/story';
import { User } from '../models/user';
import type { ProcessedImage } from '../services/media/process-image';
import type { MediaStore } from '../services/media/store';
import { buildFixtures } from './fixtures';
import { mealPhotoExpiry } from './fixtures/diet';
import { KIND, oid } from './fixtures/ids';
import { copyVariants, deleteVariants, processSeedImages } from './seed-media';
import { progressIndexes, seedProgress } from './seed-progress';
import { remainingIndexes, seedRemaining } from './seed-remaining';

export const DEFAULT_SEED_PASSWORD = 'BossFitness#2026';

function embed(mediaId: unknown, img: ProcessedImage) {
  const v = (n: 'full' | 'medium' | 'thumb') => ({
    key: img.variants[n].key,
    width: img.variants[n].width,
    height: img.variants[n].height,
  });
  return {
    mediaId,
    width: img.width,
    height: img.height,
    blurhash: img.blurhash,
    variants: { full: v('full'), medium: v('medium'), thumb: v('thumb') },
  };
}

/** The seeded first gym (docs/multi-gym-plan.md). The same id as the tests' default gym. */
export const SEED_GYM = {
  _id: new Types.ObjectId('64b000000000000000000001'),
  name: 'BOSS Fitness',
  code: 'MAIN',
  city: 'Coimbatore',
} as const;

/** Drops the connected database and inserts the QA test data (04 QA Test Plan, section 2). */
export async function runSeed(
  store: MediaStore,
  now = new Date(),
  password = DEFAULT_SEED_PASSWORD,
) {
  const db = mongoose.connection.db!;
  await db.dropDatabase();
  await Gym.syncIndexes();
  await runSystem(() => Gym.create(SEED_GYM));
  // Everything below belongs to the first gym.
  return runInGym(String(SEED_GYM._id), () => seedFirstGym(store, now, password));
}

async function seedFirstGym(store: MediaStore, now: Date, password: string) {
  const f = buildFixtures(now);

  await Promise.all([
    User.syncIndexes(),
    ShiftType.syncIndexes(),
    Settings.syncIndexes(),
    CoverRule.syncIndexes(),
    RosterEntry.syncIndexes(),
    Request.syncIndexes(),
    Attendance.syncIndexes(),
    Notification.syncIndexes(),
    PushSubscription.syncIndexes(),
    BuddyProfile.syncIndexes(),
    BuddySkip.syncIndexes(),
    BuddyInvite.syncIndexes(),
    BuddyMatch.syncIndexes(),
    Block.syncIndexes(),
    Channel.syncIndexes(),
    Media.syncIndexes(),
    Post.syncIndexes(),
    PostLike.syncIndexes(),
    SavedPost.syncIndexes(),
    Story.syncIndexes(),
    Report.syncIndexes(),
    Comment.syncIndexes(),
    StoryView.syncIndexes(),
    CheckIn.syncIndexes(),
    CheckInStats.syncIndexes(),
    GymEventModel.syncIndexes(),
    MealLog.syncIndexes(),
    DietAiUsage.syncIndexes(),
    Inquiry.syncIndexes(),
    LeadMonthStat.syncIndexes(),
    Mode.syncIndexes(),
    Plan.syncIndexes(),
    Batch.syncIndexes(),
    Offer.syncIndexes(),
    Membership.syncIndexes(),
    Payment.syncIndexes(),
    Counter.syncIndexes(),
    TrainerAssignment.syncIndexes(),
    BusinessSettings.syncIndexes(),
    RenewalReminder.syncIndexes(),
    RenewalContact.syncIndexes(),
    Expense.syncIndexes(),
    KpiTarget.syncIndexes(),
    StaffTarget.syncIndexes(),
    StaffTask.syncIndexes(),
    ...remainingIndexes(),
    ...progressIndexes(),
  ]);
  const passwordHash = await hashPassword(password); // one shared dev password for every user
  await User.insertMany(f.users.map(({ key: _key, ...u }) => ({ ...u, passwordHash })));
  await ShiftType.insertMany(f.shiftTypes);
  await Settings.insertMany(f.settings);
  await CoverRule.insertMany(f.coverRules);
  await RosterEntry.insertMany(f.rosterEntries);
  await BuddyProfile.insertMany(f.buddyProfiles);
  await Block.insertMany(f.blocks);
  await Channel.insertMany(f.channels);

  // Seed photos go through the real image pipeline once, then are copied per post and story.
  const base = await processSeedImages(store, now);
  const mediaRows: Record<string, unknown>[] = [];
  let n = 0;
  const posts = [];
  for (const [i, p] of f.posts.entries()) {
    const img = await copyVariants(store, base[p.mediaSeed]!, `post/seed/${i + 1}`);
    const mediaId = oid(KIND.media, ++n);
    mediaRows.push(
      mediaRow(mediaId, p.authorId, 'post', p.clientId, img, p.createdAt, p._id, null),
    );
    const { mediaSeed: _s, ...rest } = p;
    posts.push({ ...rest, updatedAt: p.createdAt, media: [embed(mediaId, img)] });
  }
  const staffPosts = [];
  for (const [i, p] of f.staffPosts.entries()) {
    const img = await copyVariants(store, base[p.mediaSeed]!, `post/seed/staff-${i + 1}`);
    const mediaId = oid(KIND.media, ++n);
    mediaRows.push(
      mediaRow(mediaId, p.authorId, 'post', p.clientId, img, p.createdAt, p._id, null),
    );
    const { mediaSeed: _s, ...rest } = p;
    staffPosts.push({ ...rest, updatedAt: p.createdAt, media: [embed(mediaId, img)] });
  }
  const stories = [];
  for (const [i, s] of f.stories.entries()) {
    const img = await copyVariants(store, base[s.mediaSeed]!, `story/seed/${i + 1}`);
    const mediaId = oid(KIND.media, ++n);
    mediaRows.push(
      mediaRow(mediaId, s.authorId, 'story', s.clientId, img, s.createdAt, s._id, s.expiresAt),
    );
    const { mediaSeed: _s, ...rest } = s;
    stories.push({ ...rest, media: embed(mediaId, img) });
  }
  const events = [];
  for (const [i, e] of f.events.entries()) {
    const { mediaSeed, ...rest } = e;
    if (mediaSeed === null) {
      events.push({ ...rest, photo: null });
      continue;
    }
    const img = await copyVariants(store, base[mediaSeed]!, `event/seed/${i + 1}`);
    const mediaId = oid(KIND.media, ++n);
    mediaRows.push(mediaRow(mediaId, e.createdBy, 'event', e.clientId, img, now, e._id, null));
    events.push({ ...rest, photo: embed(mediaId, img) });
  }
  const meals = [];
  for (const [i, m] of f.meals.entries()) {
    const { photoSeed, ...rest } = m;
    let photoMediaId = null;
    if (photoSeed !== null) {
      const img = await copyVariants(store, base[photoSeed]!, `meal/seed/${i + 1}`);
      photoMediaId = oid(KIND.media, ++n);
      mediaRows.push({
        ...mediaRow(
          photoMediaId,
          m.memberId,
          'post',
          `seed-meal-${i + 1}`,
          img,
          m.createdAt,
          m._id,
          mealPhotoExpiry(m),
        ),
        kind: 'meal',
        attachedTo: { type: 'meal', id: m._id },
      });
    }
    meals.push({ ...rest, photoMediaId, draftExpiresAt: null });
  }
  for (const img of base) await deleteVariants(store, img);

  await Media.insertMany(mediaRows);
  await Post.insertMany([...posts, ...staffPosts]);
  await Comment.insertMany(f.comments);
  await PostLike.insertMany(f.postLikes);
  await Story.insertMany(stories);
  await GymEventModel.insertMany(events);
  await MealLog.insertMany(meals);
  await Inquiry.insertMany([...f.inquiries, ...f.metaLeads]);
  await rebuildLeadStats({ replace: true }); // the anonymous counters, from the inquiries just inserted
  await Mode.insertMany(f.finance.modes);
  await Plan.insertMany(f.finance.plans);
  await Batch.insertMany(f.finance.batches);
  await Offer.insertMany(f.finance.offers);
  await Membership.insertMany(f.finance.memberships);
  await Payment.insertMany(f.finance.payments);
  await TrainerAssignment.insertMany(f.finance.assignments);
  await Counter.insertMany(f.finance.counters);
  await carryReceiptCounters(SEED_GYM.code); // new receipts continue as BOSS/MAIN/<FY>/…
  await BusinessSettings.insertMany(f.finance.businessSettings);
  await Notification.insertMany(f.finance.notifications);
  await RenewalReminder.insertMany(f.finance.renewalReminders);
  await Expense.insertMany(f.finance.expenses);
  await KpiTarget.insertMany(f.team.kpiTargets);
  await StaffTarget.insertMany(f.team.staffTargets);
  await StaffTask.insertMany(f.team.tasks);
  await CheckIn.insertMany(f.checkIns);
  await recomputeAllStats();
  // Reports carry the snapshot POST /reports takes; reported photos are held as evidence.
  const embedded = new Map<string, unknown>(
    [...posts, ...staffPosts].map((p) => [String(p._id), p.media[0]]),
  );
  await Report.insertMany(
    f.reports.map(({ mediaPostId, snapshot, ...r }) => ({
      ...r,
      snapshot: { ...snapshot, media: mediaPostId ? embedded.get(String(mediaPostId)) : null },
    })),
  );
  const heldPosts = f.reports.flatMap((r) => (r.mediaPostId ? [r.mediaPostId] : []));
  await Media.updateMany(
    { 'attachedTo.type': 'post', 'attachedTo.id': { $in: heldPosts } },
    { $set: { evidenceHold: true } },
  );
  await seedProgress(now); // measurements and badges, before the XP rebuild counts them
  await seedRemaining(now); // water, club and call settings, call logs, XP and absence alerts
  return f;
}

function mediaRow(
  _id: unknown,
  ownerId: unknown,
  kind: MediaKind,
  clientId: string,
  img: ProcessedImage,
  createdAt: Date,
  attachedId: unknown,
  expiresAt: Date | null,
) {
  const v = (n: 'full' | 'medium' | 'thumb') => img.variants[n];
  return {
    _id,
    ownerId,
    kind,
    status: 'attached',
    clientId,
    width: img.width,
    height: img.height,
    blurhash: img.blurhash,
    variants: { full: v('full'), medium: v('medium'), thumb: v('thumb') },
    attachedTo: { type: kind, id: attachedId },
    expiresAt,
    createdAt,
  };
}
