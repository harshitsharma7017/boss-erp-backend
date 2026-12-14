import { loadEnv } from '../src/config/env';
import { connectDb, disconnectDb } from '../src/lib/db';
import { recomputeAllStats } from '../src/services/checkins/stats';

// Rebuilds every member's stored streak stats from their check-ins. Safe to run any time.
const env = loadEnv();
await connectDb(env.MONGODB_URI);
console.log(`Recomputed check-in stats for ${await recomputeAllStats()} members.`);
await disconnectDb();
