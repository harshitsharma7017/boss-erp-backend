import { loadEnv } from './config/env';
import { connectDb, disconnectDb } from './lib/db';
import { createLogger } from './lib/logger';
import { startWorkers } from './jobs/workers';

const env = loadEnv();
const logger = createLogger(env);
if (!env.REDIS_URL) {
  logger.error('REDIS_URL is not set; the worker has nothing to do');
  process.exit(1);
}

await connectDb(env.MONGODB_URI);
const workers = await startWorkers(env, logger);

const stop = async () => {
  await workers.close();
  await disconnectDb();
  process.exit(0);
};
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
