import type { Role, UserStatus } from '../../contract';
import type { Types } from 'mongoose';
import { KIND, oid } from './ids';

export interface UserFixture {
  _id: Types.ObjectId;
  key: string;
  role: Role;
  firstName: string;
  email: string; // login: role name for owner/admin, else first name, at boss.local
  phone: string; // optional contact, clearly fake: +9190000000xx
  gender: 'male' | 'female' | 'other';
  dateOfBirth?: Date;
  womenOnlyVerifiedAt?: Date;
  rankingOptOut?: boolean;
  dietAiConsent?: { version: string; at: Date };
  nutritionGoals?: {
    kcal: number;
    proteinG: number;
    carbsG: number;
    fatG: number;
    updatedAt: Date;
  };
  status: UserStatus;
}

const u = (
  n: number,
  key: string,
  role: Role,
  firstName: string,
  gender: UserFixture['gender'],
  dob?: string,
  womenOnlyVerified = false,
): UserFixture => ({
  _id: oid(KIND.user, n),
  key,
  role,
  firstName,
  email: `${role === 'owner' || role === 'admin' ? role : firstName.toLowerCase()}@boss.local`,
  phone: `+91900000${String(n).padStart(4, '0')}`,
  gender,
  ...(dob ? { dateOfBirth: new Date(dob) } : {}),
  ...(womenOnlyVerified ? { womenOnlyVerifiedAt: new Date('2026-12-01T00:00:00Z') } : {}),
  status: 'active',
});

export const USERS: UserFixture[] = [
  u(1, 'owner', 'owner', 'Boss', 'male'),
  u(2, 'admin', 'admin', 'Priya', 'female'),
  // Trainers. A = 50 h with one Off day, B = 42 h no Off day, C = 56 h (7 Splits).
  u(11, 'trainerA', 'trainer', 'Rahul', 'male'),
  u(12, 'trainerB', 'trainer', 'Neha', 'female'),
  u(13, 'trainerC', 'trainer', 'Amit', 'male'),
  u(14, 'trainerD', 'trainer', 'Vikram', 'male'),
  u(15, 'trainerE', 'trainer', 'Sana', 'female'),
  // Members
  // Aarav has agreed to photo estimates (diet-ai-v1).
  {
    ...u(21, 'aarav', 'member', 'Aarav', 'male', '1996-04-12'),
    dietAiConsent: { version: 'diet-ai-v1', at: new Date('2026-12-01T00:00:00Z') },
  },
  u(22, 'diya', 'member', 'Diya', 'female', '1999-09-30', true),
  // Kabir has his own daily goals.
  {
    ...u(23, 'kabir', 'member', 'Kabir', 'male', '1993-01-22'),
    nutritionGoals: {
      kcal: 2600,
      proteinG: 160,
      carbsG: 300,
      fatG: 80,
      updatedAt: new Date('2026-12-01T00:00:00Z'),
    },
  },
  u(24, 'meera', 'member', 'Meera', 'female', '1990-07-05', true),
  u(25, 'rohan', 'member', 'Rohan', 'male', '2000-11-18'),
  // Ishaan has left the gym ranking (Profile switch).
  { ...u(26, 'ishaan', 'member', 'Ishaan', 'male', '1998-02-27'), rankingOptOut: true },
];

export const byKey = (key: string): UserFixture => {
  const user = USERS.find((x) => x.key === key);
  if (!user) throw new Error(`unknown fixture user ${key}`);
  return user;
};

export const TRAINERS = USERS.filter((x) => x.role === 'trainer');
export const MEMBERS = USERS.filter((x) => x.role === 'member');
