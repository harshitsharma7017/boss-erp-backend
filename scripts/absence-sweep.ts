import { loadEnv } from '../src/config/env';
import { markPushSkipped } from '../src/jobs/handlers/push';
import { runAbsenceSweep } from '../src/jobs/handlers/absence-sweep';
import { createJobQueue } from '../src/jobs/queue';
import { connectDb, disconnectDb } from '../src/lib/db';
import { forEachGym, mergeCounts } from '../src/lib/gyms';
import { createLogger } from '../src/lib/logger';
import { Notifier } from '../src/services/notifier';

// Sends the absence alerts once. Outside 09:00 to 20:59 IST it does nothing unless --any-hour.
// Like every job script it uses .env, so never point it at a shared DB by accident.
const anyHour = process.argv.includes('--any-hour');
const env = loadEnv();
const logger = createLogger(env);
await connectDb(env.MONGODB_URI);
const queue = createJobQueue(env, logger, markPushSkipped);
// Once per active gym (docs/multi-gym-plan.md, "Jobs").
const result = mergeCounts(
  await forEachGym(logger, () =>
    runAbsenceSweep(new Date(), { notifier: new Notifier(queue, logger), logger }, { anyHour }),
  ),
  { outsideHours: false, sent: 0, skipped: 0, failed: 0 },
);
console.log(
  result.outsideHours
    ? 'Absence sweep: outside 09:00 to 20:59 IST, nothing done (use --any-hour to override).'
    : `Absence sweep: ${result.sent} alert(s) sent, ${result.skipped} skipped, ${result.failed} failed.`,
);
await queue.close();
await disconnectDb();
