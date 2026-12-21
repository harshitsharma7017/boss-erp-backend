import { loadEnv } from '../src/config/env';
import { markPushSkipped } from '../src/jobs/handlers/push';
import { runAbsenceSweep } from '../src/jobs/handlers/absence-sweep';
import { createJobQueue } from '../src/jobs/queue';
import { connectDb, disconnectDb } from '../src/lib/db';
import { createLogger } from '../src/lib/logger';
import { Notifier } from '../src/services/notifier';

// Sends the absence alerts once. Outside 09:00 to 20:59 IST it does nothing unless --any-hour.
// Like every job script it uses .env, so never point it at a shared DB by accident.
const anyHour = process.argv.includes('--any-hour');
const env = loadEnv();
const logger = createLogger(env);
await connectDb(env.MONGODB_URI);
const queue = createJobQueue(env, logger, markPushSkipped);
const result = await runAbsenceSweep(
  new Date(),
  { notifier: new Notifier(queue, logger), logger },
  { anyHour },
);
console.log(
  result.outsideHours
    ? 'Absence sweep: outside 09:00 to 20:59 IST, nothing done (use --any-hour to override).'
    : `Absence sweep: ${result.sent} alert(s) sent, ${result.skipped} skipped, ${result.failed} failed.`,
);
await queue.close();
await disconnectDb();
