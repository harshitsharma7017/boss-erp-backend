import { describe, expect, it, vi } from 'vitest';
import { createMessageChannel } from '../services/messaging/factory';
import {
  BUSINESS_JOBS,
  RENEWAL_SWEEP_CRON,
  runBusinessJob,
  type BusinessJobDeps,
} from './business-jobs';
import { RENEWAL_SWEEP_CRON as FROM_WORKERS } from './workers';

const deps = (): BusinessJobDeps & { warn: ReturnType<typeof vi.fn> } => {
  const warn = vi.fn();
  return {
    notifier: {} as never,
    channel: createMessageChannel(),
    logger: { warn, info: vi.fn(), error: vi.fn() } as never,
    warn,
  };
};

describe('business job registry', () => {
  it('holds the renewal sweep with its hourly 09:00 to 20:00 IST schedule', () => {
    expect(BUSINESS_JOBS['renewal-sweep']!.cron).toEqual({
      pattern: '0 9-20 * * *',
      tz: 'Asia/Kolkata',
    });
    expect(FROM_WORKERS).toBe(RENEWAL_SWEEP_CRON);
  });

  it('every job is scheduled in IST', () => {
    for (const job of Object.values(BUSINESS_JOBS)) expect(job.cron.tz).toBe('Asia/Kolkata');
  });

  it('runs a registered job by name (the renewal sweep does nothing outside the hours)', async () => {
    const d = deps();
    // 02:00 UTC is 07:30 IST: outside 09:00 to 20:59, so the sweep returns before any query.
    expect(await runBusinessJob('renewal-sweep', new Date('2026-12-18T02:00:00Z'), d)).toBe(true);
    expect(d.warn).not.toHaveBeenCalled();
  });

  it('logs and ignores an unknown or inherited name', async () => {
    const d = deps();
    expect(await runBusinessJob('nope', new Date(), d)).toBe(false);
    expect(await runBusinessJob('constructor', new Date(), d)).toBe(false);
    expect(d.warn).toHaveBeenCalledTimes(2);
  });
});
