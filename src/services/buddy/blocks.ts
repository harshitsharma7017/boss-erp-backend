import type { ClientSession, Types } from 'mongoose';
import { audit } from '../../lib/audit';
import { Block } from '../../models/block';
import { severPair } from './cascade';

/**
 * Blocks `targetId` for `blockerId` and silently severs any invite, match and session between
 * them, all inside the caller's transaction. Returns true if a new block was created.
 */
export async function blockAndSever(
  blockerId: string | Types.ObjectId,
  targetId: string | Types.ObjectId,
  session: ClientSession,
  now: Date,
): Promise<boolean> {
  const existing = await Block.findOne({ blockerId, blockedId: targetId }).session(session);
  if (existing) return false;
  await Block.create([{ blockerId, blockedId: targetId, createdAt: now }], { session });
  await severPair(blockerId, targetId, session, now);
  await audit(
    {
      actorId: String(blockerId),
      action: 'block.create',
      entity: 'block',
      entityId: String(targetId),
    },
    { session },
  );
  return true;
}
