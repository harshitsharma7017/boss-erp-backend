import type { JobQueue } from '../jobs/queue';

/** Records enqueue calls so tests can assert them without Redis. */
export class RecordingJobQueue implements JobQueue {
  readonly pushes: string[] = [];

  async enqueuePush(notificationId: string): Promise<void> {
    this.pushes.push(notificationId);
  }

  async close(): Promise<void> {}
}
