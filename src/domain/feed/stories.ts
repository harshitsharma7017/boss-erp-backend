export interface StoryLike {
  id: string;
  authorId: string;
  createdAt: Date;
  expiresAt: Date;
  isChallenge: boolean;
  pinned: boolean;
}

export interface StoryGroupOut<T extends StoryLike> {
  authorId: string;
  isChallenge: boolean;
  allSeen: boolean;
  stories: T[];
}

/**
 * Drops expired stories, groups by author (stories oldest first). Order: the pinned challenge,
 * mine, groups with unseen stories (newest first), fully seen groups (newest first), author id.
 */
export function groupStories<T extends StoryLike>(
  stories: readonly T[],
  meId: string,
  now: Date,
  seenIds: ReadonlySet<string> = new Set(),
): StoryGroupOut<T>[] {
  const byAuthor = new Map<string, T[]>();
  for (const s of stories) {
    if (s.expiresAt.getTime() <= now.getTime()) continue;
    const list = byAuthor.get(s.authorId) ?? [];
    list.push(s);
    byAuthor.set(s.authorId, list);
  }
  const groups = [...byAuthor.entries()].map(([authorId, list]) => {
    list.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    const newest = Math.max(...list.map((s) => s.createdAt.getTime()));
    const challenge = list.some((s) => s.isChallenge || s.pinned);
    const allSeen = list.every((s) => seenIds.has(s.id));
    return { authorId, isChallenge: challenge, allSeen, stories: list, newest };
  });
  const rank = (g: { authorId: string; isChallenge: boolean; allSeen: boolean }) =>
    g.isChallenge ? 0 : g.authorId === meId ? 1 : g.allSeen ? 3 : 2;
  groups.sort(
    (a, b) => rank(a) - rank(b) || b.newest - a.newest || a.authorId.localeCompare(b.authorId),
  );
  return groups.map(({ authorId, isChallenge, allSeen, stories: s }) => ({
    authorId,
    isChallenge,
    allSeen,
    stories: s,
  }));
}
