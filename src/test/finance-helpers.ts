import { BusinessSettings } from '../models/business-settings';
import { Batch } from '../models/batch';
import { Counter } from '../models/counter';
import { Membership } from '../models/membership';
import { Mode } from '../models/mode';
import { Offer } from '../models/offer';
import { Payment } from '../models/payment';
import { Plan } from '../models/plan';
import { TrainerAssignment } from '../models/trainer-assignment';
import { User } from '../models/user';

/** Builds every finance index; the partial uniques must exist before the duplicate tests run. */
export async function syncFinanceIndexes() {
  await Promise.all([
    User.syncIndexes(),
    Mode.syncIndexes(),
    Plan.syncIndexes(),
    Batch.syncIndexes(),
    Offer.syncIndexes(),
    Membership.syncIndexes(),
    Payment.syncIndexes(),
    Counter.syncIndexes(),
    TrainerAssignment.syncIndexes(),
    BusinessSettings.syncIndexes(),
  ]);
}

/** Empties every finance collection (users are left alone). */
export async function clearFinance() {
  await Promise.all([
    Mode.deleteMany({}),
    Plan.deleteMany({}),
    Batch.deleteMany({}),
    Offer.deleteMany({}),
    Membership.deleteMany({}),
    Payment.deleteMany({}),
    Counter.deleteMany({}),
    TrainerAssignment.deleteMany({}),
    BusinessSettings.deleteMany({}),
  ]);
}
