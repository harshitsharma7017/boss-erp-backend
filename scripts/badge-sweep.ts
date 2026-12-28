import { loadEnv } from '../src/config/env';
import { markPushSkipped } from '../src/jobs/handlers/push';
import { runBadgeSweep } from '../src/jobs/handlers/badge-sweep';
import { createJobQueue } from '../src/jobs/queue';
import { connectDb, disconnectDb } from '../src/lib/db';
import { forEachGym, mergeCounts } from '../src/lib/gyms';
import { createLogger } from '../src/lib/logger';
import { Notifier } from '../src/services/notifier';

// Awards any badge the hooks missed, once. Like every job script it uses .env, so never point it at
// a shared DB by accident.
const env = loadEnv();
const logger = createLogger(env);
await connectDb(env.MONGODB_URI);
const queue = createJobQueue(env, logger, markPushSkipped);
const result = mergeCounts(
  await forEachGym(logger, () =>
    runBadgeSweep(new Date(), { notifier: new Notifier(queue, logger), logger }),
  ),
  { members: 0, awarded: 0, failed: 0 },
);
console.log(
  `Badge sweep: ${result.members} member(s) checked, ${result.awarded} badge(s) awarded, ${result.failed} failed.`,
);
await queue.close();
await disconnectDb();
