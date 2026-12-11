export interface BlockPair {
  blockerId: string;
  blockedId: string;
}

/** Author ids the viewer must never see: blocks in either direction, suspended and feed-restricted users. */
export function hiddenAuthorIds(input: {
  meId: string;
  blocks: readonly BlockPair[];
  suspendedIds: Iterable<string>;
  restrictedIds: Iterable<string>;
}): Set<string> {
  const out = new Set<string>();
  for (const b of input.blocks) {
    if (b.blockerId === input.meId) out.add(b.blockedId);
    else if (b.blockedId === input.meId) out.add(b.blockerId);
  }
  for (const id of input.suspendedIds) out.add(id);
  for (const id of input.restrictedIds) out.add(id);
  out.delete(input.meId);
  return out;
}
