import { loadEnv } from '../src/config/env';
import { connectDb, disconnectDb } from '../src/lib/db';
import { migrateToGyms } from '../src/services/gyms/migrate';

// One-off, idempotent (docs/multi-gym-plan.md, "Migration"): moves everything into the first gym.
// Prints counts only. Uses .env: back up the database first and never point it at one by accident.
const env = loadEnv();
await connectDb(env.MONGODB_URI);
const r = await migrateToGyms({ scanLocation: env.SCAN_LOCATION_ID });
console.log(`First gym ${r.createdGym ? 'created' : 'already there'}: ${r.gymId}`);
const rows = Object.entries(r.filled);
if (rows.length === 0) console.log('Nothing to fill: every document already has a gym.');
for (const [collection, n] of rows) console.log(`  ${collection.padEnd(28)} ${n}`);
await disconnectDb();
