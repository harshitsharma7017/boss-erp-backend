import { BLOCKS, BUDDY_PROFILES } from './buddy';
import { CHANNELS, buildPostLikes, buildPosts, buildReports, buildStories } from './feed';
import { COVER_RULES, SETTINGS, SHIFT_TYPES, buildRosterEntries } from './roster';
import { USERS } from './users';

export function buildFixtures(now: Date = new Date()) {
  const posts = buildPosts(now);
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
    postLikes: buildPostLikes(posts),
    stories: buildStories(now),
    reports: buildReports(now),
  };
}
export type Fixtures = ReturnType<typeof buildFixtures>;
