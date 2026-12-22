import type { Logger } from 'pino';
import type { Env } from './config/env';
import type { JobQueue } from './jobs/queue';
import type { MediaStore } from './services/media/store';
import type { NutritionAi } from './services/diet/ai/types';
import type { InsightsAi } from './services/progress/ai/types';
import type { Notifier } from './services/notifier';

/** Shared dependencies handed to the routers that need them. */
export interface AppContext {
  env: Env;
  logger: Logger;
  queue: JobQueue;
  notifier: Notifier;
  clock: () => Date;
  /** Where Community photos are stored. */
  store: MediaStore;
  /** Photo meal estimates (Gemini, the stub, or off). */
  nutritionAi: NutritionAi;
  /** Progress insights (Gemini, the stub, or off): the same key and switch as Diet. */
  insightsAi: InsightsAi;
  /** Real Meta lead imports per staff member per hour; the default is 10. */
  importsPerHour?: number;
}
