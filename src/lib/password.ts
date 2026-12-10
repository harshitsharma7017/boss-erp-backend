import { randomInt } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { HttpError } from './http-error';

// argon2id (the library default algorithm) with the OWASP minimum cost: 19 MiB, 2 passes.
const ARGON_OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (password: string): Promise<string> => hash(password, ARGON_OPTIONS);

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;

/** Verifies against a fixed hash so an unknown email costs about the same as a wrong password. */
export async function verifyDummy(password: string): Promise<void> {
  dummyHash ??= hashPassword('dummy-password-for-timing-only');
  await verifyPassword(await dummyHash, password);
}

// No look-alikes (0/O, 1/l/I) so staff can read it out or write it down.
const TEMP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

export function generateTemporaryPassword(length = 14): string {
  let out = '';
  for (let i = 0; i < length; i++) out += TEMP_ALPHABET[randomInt(TEMP_ALPHABET.length)];
  return out;
}

/** Extra rules on top of the contract passwordSchema (length is checked there). */
export function assertAcceptableNewPassword(
  newPassword: string,
  user: { email: string },
  currentPassword?: string,
): void {
  if (newPassword.toLowerCase() === user.email.toLowerCase()) {
    throw HttpError.badRequest('Password must not be your email');
  }
  if (currentPassword !== undefined && newPassword === currentPassword) {
    throw HttpError.badRequest('New password must be different from the current one');
  }
}
