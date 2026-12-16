import { userListItemSchema, type Role } from '../../contract';
import { canManage } from '../../domain/users/manage';
import type { User } from '../../models/user';

/** Phone goes only to owner/admin, and only for users they manage or themselves. */
export function userListItem(
  u: InstanceType<typeof User>,
  actor?: { id: string; role: Role },
  optedIn = false,
) {
  const visible = !!actor && (u.id === actor.id || canManage(actor.role, u.role));
  return userListItemSchema.parse({
    id: u.id,
    firstName: u.firstName,
    email: u.email,
    phone: visible ? (u.phone ?? null) : null,
    role: u.role,
    status: u.status,
    mustChangePassword: u.mustChangePassword,
    createdAt: u.createdAt.toISOString(),
    memberDetails:
      actor && u.role === 'member' && canManage(actor.role, u.role)
        ? {
            gender: u.gender ?? null,
            dateOfBirth: u.dateOfBirth ? u.dateOfBirth.toISOString().slice(0, 10) : null,
            womenOnlyVerified: !!u.womenOnlyVerifiedAt,
            buddyRestricted: !!u.buddyRestrictedAt,
            buddyOptedIn: optedIn,
            feedRestrictedAt: u.feedRestrictedAt ? u.feedRestrictedAt.toISOString() : null,
          }
        : null,
  });
}
