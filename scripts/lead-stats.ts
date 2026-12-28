import { loadEnv } from '../src/config/env';
import { connectDb, disconnectDb } from '../src/lib/db';
import { forEachGym, mergeCounts } from '../src/lib/gyms';
import { rebuildLeadStats } from '../src/services/leads/lead-stats';

// Rebuilds the anonymous lead counters from the inquiries that exist now. Run once at deploy, and
// after a seed edit. It never lowers a counter unless you pass --replace (which forgets every
// inquiry already purged or deleted). Prints counts only. Uses .env: never point it at a shared DB
// by accident.
const env = loadEnv();
const replace = process.argv.includes('--replace');
await connectDb(env.MONGODB_URI);
const r = mergeCounts(await forEachGym(undefined, () => rebuildLeadStats({ replace })), {
  keys: 0,
  created: 0,
  enrolled: 0,
  keptHigher: 0,
});
console.log(
  `Lead stats ${replace ? 'replaced' : 'merged'}: ${r.keys} counters from ${r.created} inquiries ` +
    `(${r.enrolled} enrolled); ${r.keptHigher} counters kept higher than the live inquiries.`,
);
await disconnectDb();
