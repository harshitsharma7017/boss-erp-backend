import { XP_MAX_LEVEL } from '../../contract';

/** XP needed to start level n: 50 x n x (n - 1). L1 0, L2 100, L3 300, L4 600, L5 1000 ... */
export const levelStart = (n: number): number => 50 * n * (n - 1);

/** The level for a total, from 1 and capped at XP_MAX_LEVEL. */
export function levelFor(xp: number): number {
  const total = Math.max(0, Math.floor(xp));
  let n = Math.floor((1 + Math.sqrt(1 + 0.08 * total)) / 2);
  while (n < XP_MAX_LEVEL && levelStart(n + 1) <= total) n += 1; // float guard
  while (n > 1 && levelStart(n) > total) n -= 1;
  return Math.min(Math.max(n, 1), XP_MAX_LEVEL);
}

export interface LevelProgress {
  level: number;
  levelStartXp: number;
  /** Null at the top level. */
  nextLevelXp: number | null;
}

export function levelProgress(xp: number): LevelProgress {
  const level = levelFor(xp);
  return {
    level,
    levelStartXp: levelStart(level),
    nextLevelXp: level >= XP_MAX_LEVEL ? null : levelStart(level + 1),
  };
}
