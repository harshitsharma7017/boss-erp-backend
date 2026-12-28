import { loadEnv } from '../src/config/env';
import { runMissedSweep } from '../src/jobs/handlers/missed-sweep';
import { connectDb, disconnectDb } from '../src/lib/db';
import { forEachGym } from '../src/lib/gyms';

const env = loadEnv();
await connectDb(env.MONGODB_URI);
const marked = (await forEachGym(undefined, () => runMissedSweep(new Date()))).reduce(
  (a, b) => a + b,
  0,
);
console.log(`Missed sweep: marked ${marked} segment(s).`);
await disconnectDb();
