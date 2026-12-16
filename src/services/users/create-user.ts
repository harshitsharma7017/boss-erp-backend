import type { ClientSession } from 'mongoose';
import type { CreateUser, Role } from '../../contract';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { generateTemporaryPassword, hashPassword } from '../../lib/password';
import { canManage } from '../../domain/users/manage';
import { User } from '../../models/user';

/** Hash outside any transaction: argon2id is slow and withTransaction may retry its callback. */
export async function issueTemporaryPassword(): Promise<{
  temporaryPassword: string;
  passwordHash: string;
}> {
  const temporaryPassword = generateTemporaryPassword();
  return { temporaryPassword, passwordHash: await hashPassword(temporaryPassword) };
}

/**
 * Inserts the user and writes the `user.create` audit row, inside `session` when given.
 * Throws 403 if the actor may not create `input.role`; maps E11000 to a 409 conflict.
 */
export async function createUserAccount(
  actor: { id: string; role: Role },
  input: CreateUser,
  passwordHash: string,
  session?: ClientSession,
): Promise<InstanceType<typeof User>> {
  if (!canManage(actor.role, input.role)) throw HttpError.forbidden();
  let user;
  try {
    const doc = { ...input, passwordHash, mustChangePassword: true };
    [user] = await User.create([doc], session ? { session } : {});
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw HttpError.conflict('A user with that email or phone already exists');
    }
    throw err;
  }
  await audit(
    {
      actorId: actor.id,
      action: 'user.create',
      entity: 'user',
      entityId: user!.id,
      after: { email: user!.email, role: user!.role, firstName: user!.firstName },
    },
    session ? { session } : {},
  );
  return user!;
}
