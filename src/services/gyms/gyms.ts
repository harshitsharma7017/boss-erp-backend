import { Types } from 'mongoose';
import type { Gym as GymDto, GymRef } from '../../contract';
import { runSystem } from '../../lib/gym-context';
import { Gym } from '../../models/gym';

type GymRow = {
  _id: Types.ObjectId;
  name: string;
  code: string;
  city?: string | null;
  address?: string | null;
  active: boolean;
  createdAt?: Date;
};

export const gymDto = (g: GymRow): GymDto => ({
  id: String(g._id),
  name: g.name,
  code: g.code,
  city: g.city ?? '',
  address: g.address ?? '',
  active: g.active,
  createdAt: (g.createdAt ?? new Date(0)).toISOString(),
});

/** The short gym form for the session; null for the owner (no home gym) or an unknown id. */
export async function gymRefFor(gymId: unknown): Promise<GymRef | null> {
  if (!gymId || !Types.ObjectId.isValid(String(gymId))) return null;
  const g = await runSystem(() =>
    Gym.findById(gymId, { name: 1, code: 1 }).lean<Pick<GymRow, '_id' | 'name' | 'code'>>().exec(),
  );
  return g ? { id: String(g._id), name: g.name, code: g.code } : null;
}
