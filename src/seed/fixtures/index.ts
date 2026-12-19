import { BLOCKS, BUDDY_PROFILES } from './buddy';
import { buildCheckIns } from './checkins';
import { buildEvents } from './events';
import { buildFinance } from './finance';
import { buildInquiries } from './inquiries';
import { buildMetaLeads } from './leads';
import { buildMeals } from './diet';
import { buildTeam } from './team';
import {
  CHANNELS,
  buildComments,
  buildPostLikes,
  buildPosts,
  buildReports,
  buildStaffPosts,
  buildStories,
  commentCounts,
} from './feed';
import { COVER_RULES, SETTINGS, SHIFT_TYPES, buildRosterEntries } from './roster';
import { USERS } from './users';

export function buildFixtures(now: Date = new Date()) {
  const base = buildPosts(now);
  const comments = buildComments(base, now);
  const counts = commentCounts(comments);
  const posts = base.map((p) => ({ ...p, commentCount: counts.get(String(p._id)) ?? 0 }));
  return {
    users: USERS,
    shiftTypes: SHIFT_TYPES,
    coverRules: COVER_RULES,
    settings: [SETTINGS],
    rosterEntries: buildRosterEntries(now),
    buddyProfiles: BUDDY_PROFILES,
    blocks: BLOCKS,
    channels: CHANNELS,
    posts,
    staffPosts: buildStaffPosts(now),
    comments,
    postLikes: buildPostLikes(posts),
    stories: buildStories(now),
    reports: buildReports(now, posts, comments),
    checkIns: buildCheckIns(now),
    events: buildEvents(now),
    meals: buildMeals(now),
    inquiries: buildInquiries(now),
    // Meta ads leads, in the same collection as `inquiries` (kept apart so the original six are untouched).
    metaLeads: buildMetaLeads(now),
    finance: buildFinance(now),
    team: buildTeam(now),
  };
}
export type Fixtures = ReturnType<typeof buildFixtures>;
