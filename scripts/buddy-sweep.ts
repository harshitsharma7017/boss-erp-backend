import { loadEnv } from '../src/config/env';
import { markPushSkipped } from '../src/jobs/handlers/push';
import { runBuddySweep } from '../src/jobs/handlers/buddy-sweep';
import { createJobQueue } from '../src/jobs/queue';
import { connectDb, disconnectDb } from '../src/lib/db';
import { forEachGym, mergeCounts } from '../src/lib/gyms';
import { createLogger } from '../src/lib/logger';
import { Notifier } from '../src/services/notifier';

const env = loadEnv();
const logger = createLogger(env);
await connectDb(env.MONGODB_URI);
const queue = createJobQueue(env, logger, markPushSkipped);
const result = mergeCounts(
  await forEachGym(logger, () =>
    runBuddySweep(new Date(), { notifier: new Notifier(queue, logger) }),
  ),
  { remindersSent: 0, remindersSkipped: 0, invitesExpired: 0 },
);
console.log(
  `Buddy sweep: ${result.remindersSent} reminder(s) sent, ${result.remindersSkipped} skipped, ${result.invitesExpired} invite(s) expired.`,
);
await queue.close();
await disconnectDb();
