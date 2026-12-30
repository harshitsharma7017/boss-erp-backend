import type { JobQueue } from '../jobs/queue';

/** Records enqueue calls so tests can assert them without Redis. */
export class RecordingJobQueue implements JobQueue {
  readonly pushes: string[] = [];

  async enqueuePush(notificationId: string): Promise<void> {
    this.pushes.push(notificationId);
  }

  readonly whatsapp: { id: string; delayMs: number }[] = [];

  async enqueueWhatsApp(notificationId: string, delayMs = 0): Promise<void> {
    this.whatsapp.push({ id: notificationId, delayMs });
  }

  async close(): Promise<void> {}
}
