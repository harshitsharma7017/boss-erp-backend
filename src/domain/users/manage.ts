import type { Role } from '../../contract';

/** Which roles each staff role may create, reset, suspend or activate. Nobody manages an owner. */
export const MANAGES: Partial<Record<Role, readonly Role[]>> = {
  owner: ['admin', 'trainer', 'member'],
  admin: ['trainer', 'member'],
};

export const canManage = (actor: Role, target: Role) => !!MANAGES[actor]?.includes(target);
