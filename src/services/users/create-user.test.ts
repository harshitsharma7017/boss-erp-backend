import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CreateUser } from '../../contract';
import { AuditLog } from '../../models/audit-log';
import { User } from '../../models/user';
import { closeTestDb, connectTestDb } from '../../test/helpers';
import { createUserAccount, issueTemporaryPassword } from './create-user';

const owner = { id: new mongoose.Types.ObjectId().toString(), role: 'owner' as const };
const admin = { id: new mongoose.Types.ObjectId().toString(), role: 'admin' as const };
const input: CreateUser = {
  email: 'nia@boss.test',
  firstName: 'Nia',
  phone: '+919000010001',
  role: 'member',
  gender: 'female',
  dateOfBirth: new Date('1995-01-01T00:00:00Z'),
};

beforeAll(async () => {
  await connectTestDb();
  await User.syncIndexes();
});
afterAll(closeTestDb);
beforeEach(async () => {
  await User.deleteMany({});
  await AuditLog.deleteMany({});
});

describe('issueTemporaryPassword', () => {
  it('returns a password and its argon2id hash', async () => {
    const { temporaryPassword, passwordHash } = await issueTemporaryPassword();
    expect(temporaryPassword.length).toBeGreaterThan(8);
    expect(passwordHash).toMatch(/^\$argon2id\$/);
  });
});

describe('createUserAccount', () => {
  it('creates the user and the user.create audit row', async () => {
    const user = await createUserAccount(owner, input, 'hash');
    expect(user.mustChangePassword).toBe(true);
    const rows = await AuditLog.find({ action: 'user.create' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toEqual({ email: 'nia@boss.test', role: 'member', firstName: 'Nia' });
  });

  it('leaves no user and no audit row when the transaction aborts', async () => {
    const session = await mongoose.startSession();
    await expect(
      session.withTransaction(async () => {
        await createUserAccount(owner, input, 'hash', session);
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    await session.endSession();
    expect(await User.countDocuments({})).toBe(0);
    expect(await AuditLog.countDocuments({})).toBe(0);
  });

  it('maps a duplicate email or phone to a conflict', async () => {
    await createUserAccount(owner, input, 'hash');
    await expect(createUserAccount(owner, input, 'hash')).rejects.toMatchObject({
      status: 409,
      message: 'A user with that email or phone already exists',
    });
  });

  it('refuses an admin creating an admin', async () => {
    await expect(
      createUserAccount(admin, { ...input, role: 'admin' }, 'hash'),
    ).rejects.toMatchObject({ status: 403 });
    expect(await User.countDocuments({})).toBe(0);
  });
});
