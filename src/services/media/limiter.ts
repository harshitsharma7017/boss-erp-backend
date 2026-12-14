import { HttpError } from '../../lib/http-error';

/** At most `max` image pipelines run at once; a wait longer than `waitMs` gives 503 media_busy. */
export class Limiter {
  private active = 0;
  private readonly waiters: (() => void)[] = [];

  constructor(
    private readonly max = 2,
    private readonly waitMs = 20_000,
    private readonly busy: () => HttpError = () =>
      new HttpError(503, 'Photo processing is busy, try again', 'media_busy'),
  ) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const grant = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        const i = this.waiters.indexOf(grant);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(this.busy());
      }, this.waitMs);
      this.waiters.push(grant);
    });
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next)
      next(); // hand the slot straight over
    else this.active--;
  }
}
