import { loadEnv } from '../src/config/env';
import { runMissedSweep } from '../src/jobs/handlers/missed-sweep';
import { connectDb, disconnectDb } from '../src/lib/db';

const env = loadEnv();
await connectDb(env.MONGODB_URI);
const marked = await runMissedSweep(new Date());
console.log(`Missed sweep: marked ${marked} segment(s).`);
await disconnectDb();
