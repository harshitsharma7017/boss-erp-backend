import { loadEnv } from '../src/config/env';
import { connectDb, disconnectDb } from '../src/lib/db';
import { forEachGym } from '../src/lib/gyms';
import { recomputeAllStats } from '../src/services/checkins/stats';

// Rebuilds every member's stored streak stats from their check-ins. Safe to run any time.
const env = loadEnv();
await connectDb(env.MONGODB_URI);
const n = (await forEachGym(undefined, () => recomputeAllStats())).reduce((a, b) => a + b, 0);
console.log(`Recomputed check-in stats for ${n} members.`);
await disconnectDb();
