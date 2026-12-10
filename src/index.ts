import { createApp } from './app';
import { loadEnv } from './config/env';
import { markPushSkipped } from './jobs/handlers/push';
import { createJobQueue } from './jobs/queue';
import { startWorkers } from './jobs/workers';
import { connectDb } from './lib/db';
import { createLogger } from './lib/logger';

const env = loadEnv();
const logger = createLogger(env);

await connectDb(env.MONGODB_URI).catch((err: unknown) => {
  logger.error({ err }, 'MongoDB connection failed; is `npm run dev:db` running?');
  process.exit(1);
});

const queue = createJobQueue(env, logger, markPushSkipped);
// RUN_WORKERS=inline runs the workers in this process (default in development with Redis).
const workers =
  env.RUN_WORKERS === 'inline' && env.REDIS_URL ? await startWorkers(env, logger) : undefined;

const app = createApp({ env, logger, queue });
const server = app.listen(env.PORT, () =>
  logger.info(`API listening on http://localhost:${env.PORT}`),
);

const stop = () => {
  server.close();
  void Promise.all([workers?.close(), queue.close()]).finally(() => process.exit(0));
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
