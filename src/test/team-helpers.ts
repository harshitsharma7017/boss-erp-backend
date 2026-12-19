import { KpiTarget } from '../models/kpi-target';
import { StaffTarget } from '../models/staff-target';
import { StaffTask } from '../models/staff-task';

/** Builds the phase E indexes (the unique ones must exist before the duplicate tests run). */
export async function syncTeamIndexes() {
  await Promise.all([KpiTarget.syncIndexes(), StaffTarget.syncIndexes(), StaffTask.syncIndexes()]);
}

/** Empties the phase E collections (users are left alone). */
export async function clearTeam() {
  await Promise.all([
    KpiTarget.deleteMany({}),
    StaffTarget.deleteMany({}),
    StaffTask.deleteMany({}),
  ]);
}
