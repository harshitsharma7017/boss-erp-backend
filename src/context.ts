import type { Logger } from 'pino';
import type { Env } from './config/env';
import type { JobQueue } from './jobs/queue';
import type { Notifier } from './services/notifier';

/** Shared dependencies handed to the routers that need them. */
export interface AppContext {
  env: Env;
  logger: Logger;
  queue: JobQueue;
  notifier: Notifier;
  clock: () => Date;
}
