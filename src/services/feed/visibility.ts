import { hiddenAuthorIds } from '../../domain/feed/visibility';
import { Block } from '../../models/block';
import { User } from '../../models/user';

/** Author ids this member must never see (blocks both ways, suspended and feed-restricted). One place for every feed read. */
export async function hiddenAuthorsFor(meId: string): Promise<Set<string>> {
  const [blocks, flagged] = await Promise.all([
    Block.find(
      { $or: [{ blockerId: meId }, { blockedId: meId }] },
      { blockerId: 1, blockedId: 1 },
    ).lean(),
    User.find(
      { $or: [{ status: 'suspended' }, { feedRestrictedAt: { $ne: null } }] },
      { status: 1, feedRestrictedAt: 1 },
    ).lean(),
  ]);
  return hiddenAuthorIds({
    meId,
    blocks: blocks.map((b) => ({ blockerId: String(b.blockerId), blockedId: String(b.blockedId) })),
    suspendedIds: flagged.filter((u) => u.status === 'suspended').map((u) => String(u._id)),
    restrictedIds: flagged.filter((u) => u.feedRestrictedAt).map((u) => String(u._id)),
  });
}
