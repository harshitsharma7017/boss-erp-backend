import { loadEnv } from '../src/config/env';
import { markPushSkipped } from '../src/jobs/handlers/push';
import { runRenewalSweep } from '../src/jobs/handlers/renewal-sweep';
import { createJobQueue } from '../src/jobs/queue';
import { connectDb, disconnectDb } from '../src/lib/db';
import { forEachGym, mergeCounts } from '../src/lib/gyms';
import { createLogger } from '../src/lib/logger';
import { createMessageChannel } from '../src/services/messaging/factory';
import { Notifier } from '../src/services/notifier';

// Sends the renewal reminders once. Outside 09:00 to 20:59 IST it does nothing unless --any-hour.
const anyHour = process.argv.includes('--any-hour');
const env = loadEnv();
const logger = createLogger(env);
await connectDb(env.MONGODB_URI);
const queue = createJobQueue(env, logger, markPushSkipped);
const channel = createMessageChannel(env);
const result = mergeCounts(
  await forEachGym(logger, () =>
    runRenewalSweep(
      new Date(),
      { notifier: new Notifier(queue, logger), channel, logger },
      { anyHour },
    ),
  ),
  { outsideHours: false, sent: 0, skipped: 0, failed: 0 },
);
console.log(
  result.outsideHours
    ? 'Renewal sweep: outside 09:00 to 20:59 IST, nothing done (use --any-hour to override).'
    : `Renewal sweep: ${result.sent} reminder(s) sent, ${result.skipped} skipped, ${result.failed} failed.`,
);
await queue.close();
await disconnectDb();
