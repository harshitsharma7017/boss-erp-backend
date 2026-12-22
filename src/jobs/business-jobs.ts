import type { Logger } from 'pino';
import type { MessageChannel } from '../services/messaging/channel';
import type { Notifier } from '../services/notifier';
import { runAbsenceSweep } from './handlers/absence-sweep';
import { runBadgeSweep } from './handlers/badge-sweep';
import { runRenewalSweep } from './handlers/renewal-sweep';
import { runXpSweep } from './handlers/xp-sweep';

/** What a business job receives. Every job takes `now`, so tests control the clock. */
export interface BusinessJobDeps {
  notifier: Notifier;
  /** Outside message channel (WhatsApp or SMS). Disabled today. */
  channel: MessageChannel;
  logger: Logger;
}

export interface BusinessJob {
  /** BullMQ job scheduler pattern, always in IST. */
  cron: { pattern: string; tz: string };
  run(now: Date, deps: BusinessJobDeps): Promise<void>;
}

/** Hourly from 09:00 to 20:00 IST, so a sweep after downtime catches up inside the reminder hours. */
export const RENEWAL_SWEEP_CRON = { pattern: '0 9-20 * * *', tz: 'Asia/Kolkata' } as const;

/**
 * The jobs on the `business` queue, by name. The worker upserts one scheduler per entry and runs the
 * entry whose name matches the job; an unknown name is logged and ignored. A new job is one entry
 * here plus a `scripts/<name>.ts` and an `npm run job:<name>` line.
 */
export const BUSINESS_JOBS: Record<string, BusinessJob> = {
  'renewal-sweep': {
    cron: RENEWAL_SWEEP_CRON,
    async run(now, { notifier, channel, logger }) {
      const r = await runRenewalSweep(now, { notifier, channel, logger });
      if (r.sent + r.skipped + r.failed > 0) logger.info(r, 'renewal sweep');
    },
  },
  // Hourly at :05 from 09:05 to 20:05 IST; the sweep itself also does nothing outside 09:00 to 20:59.
  'absence-sweep': {
    cron: { pattern: '5 9-20 * * *', tz: 'Asia/Kolkata' },
    async run(now, { notifier, logger }) {
      const r = await runAbsenceSweep(now, { notifier, logger });
      if (r.sent + r.skipped + r.failed > 0) logger.info(r, 'absence sweep');
    },
  },
  // Daily at 09:00 IST (not overnight, so badge pushes arrive in the day), before the XP sweep.
  'badge-sweep': {
    cron: { pattern: '0 9 * * *', tz: 'Asia/Kolkata' },
    async run(now, { notifier, logger }) {
      const r = await runBadgeSweep(now, { notifier, logger });
      if (r.awarded + r.failed > 0) logger.info(r, 'badge sweep');
    },
  },
  // Daily at 09:15 IST, after the 09:00 badge sweep, so badges are counted and level-ups go out in hours.
  'xp-sweep': {
    cron: { pattern: '15 9 * * *', tz: 'Asia/Kolkata' },
    async run(now, { notifier, logger }) {
      const r = await runXpSweep(now, { notifier, logger });
      if (r.members + r.failed > 0) logger.info(r, 'xp sweep');
    },
  },
};

/** Runs the named job; returns false (and does nothing) for a name that is not registered. */
export async function runBusinessJob(
  name: string,
  now: Date,
  deps: BusinessJobDeps,
): Promise<boolean> {
  const job = Object.hasOwn(BUSINESS_JOBS, name) ? BUSINESS_JOBS[name] : undefined;
  if (!job) {
    deps.logger.warn({ job: name }, 'unknown business job ignored');
    return false;
  }
  await job.run(now, deps);
  return true;
}
