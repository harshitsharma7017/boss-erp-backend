import { loadEnv } from '../src/config/env';
import { markPushSkipped } from '../src/jobs/handlers/push';
import { runXpSweep } from '../src/jobs/handlers/xp-sweep';
import { createJobQueue } from '../src/jobs/queue';
import { connectDb, disconnectDb } from '../src/lib/db';
import { forEachGym, mergeCounts } from '../src/lib/gyms';
import { createLogger } from '../src/lib/logger';
import { Notifier } from '../src/services/notifier';

// Rebuilds every member's XP once. Level-up notifications go out only from 09:00 to 20:59 IST.
// Like every job script it uses .env, so never point it at a shared DB by accident.
const env = loadEnv();
const logger = createLogger(env);
await connectDb(env.MONGODB_URI);
const queue = createJobQueue(env, logger, markPushSkipped);
const result = mergeCounts(
  await forEachGym(logger, () =>
    runXpSweep(new Date(), { notifier: new Notifier(queue, logger), logger }),
  ),
  { members: 0, leveledUp: 0, failed: 0 },
);
console.log(
  `XP sweep: ${result.members} member(s) refreshed, ${result.leveledUp} level-up(s), ${result.failed} failed.`,
);
await queue.close();
await disconnectDb();
