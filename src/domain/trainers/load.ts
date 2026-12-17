export interface TrainerLoadRow {
  trainerId: string;
  clients: number;
  limit: number;
  over: boolean;
}

/** Over the limit means strictly more clients than the limit. */
export function trainerLoad(
  rows: { trainerId: string; clients: number }[],
  limit: number,
): TrainerLoadRow[] {
  return rows.map((r) => ({ ...r, limit, over: r.clients > limit }));
}
