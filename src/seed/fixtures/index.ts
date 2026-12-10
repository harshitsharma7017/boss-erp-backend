import { BLOCKS, BUDDY_PROFILES } from './buddy';
import { CHANNELS, buildPosts, buildReports, buildStories } from './feed';
import { COVER_RULES, SETTINGS, SHIFT_TYPES, buildRosterEntries } from './roster';
import { USERS } from './users';

export function buildFixtures(mediaBaseUrl: string, now: Date = new Date()) {
  return {
    users: USERS,
    shiftTypes: SHIFT_TYPES,
    coverRules: COVER_RULES,
    settings: [SETTINGS],
    rosterEntries: buildRosterEntries(now),
    buddyProfiles: BUDDY_PROFILES,
    blocks: BLOCKS,
    channels: CHANNELS,
    posts: buildPosts(mediaBaseUrl, now),
    stories: buildStories(mediaBaseUrl, now),
    reports: buildReports(now),
  };
}
export type Fixtures = ReturnType<typeof buildFixtures>;
