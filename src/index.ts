import { createApp } from './app';
import { loadEnv } from './config/env';
import { connectDb } from './lib/db';
import { createLogger } from './lib/logger';

const env = loadEnv();
const logger = createLogger(env);

await connectDb(env.MONGODB_URI).catch((err: unknown) => {
  logger.error({ err }, 'MongoDB connection failed; is `npm run dev:db` running?');
  process.exit(1);
});

const app = createApp({ env, logger });
app.listen(env.PORT, () => logger.info(`API listening on http://localhost:${env.PORT}`));
