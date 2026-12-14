import { RANK_WINDOW_DAYS } from '../../contract';
import { addDays } from '../roster-rules/week';

/** The rolling rank window, both ends included. */
export const rankWindow = (today: string) => ({
  from: addDays(today, -(RANK_WINDOW_DAYS - 1)),
  to: today,
});

/** Competition ranking (1, 1, 3): ties share a rank and reveal no one. Null with no visits. */
export const competitionRank = (myVisits: number, visitsAboveMe: number): number | null =>
  myVisits > 0 ? 1 + visitsAboveMe : null;
