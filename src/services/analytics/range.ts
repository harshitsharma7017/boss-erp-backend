import { istMonth, monthsBetween } from '../../domain/finance/dates';
import { HttpError } from '../../lib/http-error';

/** The months of a report range (inclusive, at most 24, not after the current IST month), or 400 `range_invalid`. */
export function reportMonths(q: { from: string; to: string }, today: string): string[] {
  const invalid = () => new HttpError(400, 'Pick a valid month range', 'range_invalid');
  let months: string[];
  try {
    months = monthsBetween(q.from, q.to);
  } catch {
    throw invalid();
  }
  if (q.to > istMonth(today)) throw invalid();
  return months;
}
