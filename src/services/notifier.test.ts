import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NoopJobQueue } from '../jobs/queue';
import { Notification } from '../models/notification';
import { closeTestDb, connectTestDb } from '../test/helpers';
import { RecordingJobQueue } from '../test/recording-queue';
import { Notifier } from './notifier';
import { markWhatsAppSkipped } from './whatsapp/status';

beforeAll(connectTestDb);
afterAll(closeTestDb);
beforeEach(async () => {
  await Notification.deleteMany({});
});

const userId = () => new Types.ObjectId().toString();
const decision = { requestId: 'r', requestType: 'swap', date: '2027-01-05', note: null };
const notifyAndDispatch = async (notifier: Notifier, type: 'request_approved' | 'level_up') => {
  const ids = await notifier.notify([userId()], type, decision);
  await notifier.dispatch(ids);
  return (await Notification.findById(ids[0]))!;
};

describe('Notifier and WhatsApp', () => {
  it('WA-01: with WhatsApp off, no job is queued and the document has whatsapp null', async () => {
    const queue = new RecordingJobQueue();
    const n = await notifyAndDispatch(new Notifier(queue), 'request_approved');
    expect(n.whatsapp).toBeNull();
    expect(queue.pushes).toEqual([n.id]);
    expect(queue.whatsapp).toEqual([]);
  });

  it('WA-03: only the listed types get a WhatsApp job, beside the push job', async () => {
    const queue = new RecordingJobQueue();
    const notifier = new Notifier(queue, undefined, { whatsapp: true });
    const other = await notifyAndDispatch(notifier, 'level_up');
    expect(other.whatsapp).toBeNull();
    const n = await notifyAndDispatch(notifier, 'request_approved');
    expect(n.whatsapp).toMatchObject({ status: 'pending', attempts: 0 });
    expect(queue.pushes).toEqual([other.id, n.id]);
    expect(queue.whatsapp).toEqual([{ id: n.id, delayMs: 0 }]);
  });

  it('delays shift changes by two minutes', async () => {
    const queue = new RecordingJobQueue();
    const notifier = new Notifier(queue, undefined, { whatsapp: true });
    const ids = await notifier.notify([userId()], 'shift_changed', {});
    await notifier.dispatch(ids);
    expect(queue.whatsapp).toEqual([{ id: ids[0], delayMs: 120_000 }]);
  });

  it('marks the message failed when it cannot be queued, and never throws', async () => {
    const queue = new RecordingJobQueue();
    vi.spyOn(queue, 'enqueueWhatsApp').mockRejectedValue(new Error('redis down'));
    const logger = { error: vi.fn() };
    const n = await notifyAndDispatch(
      new Notifier(queue, logger, { whatsapp: true }),
      'request_approved',
    );
    expect(n.whatsapp).toMatchObject({ status: 'failed', lastError: 'not_queued' });
    expect(logger.error).toHaveBeenCalled();
  });

  it('without a queue the message is marked skipped', async () => {
    const queue = new NoopJobQueue(undefined, undefined, markWhatsAppSkipped);
    const n = await notifyAndDispatch(
      new Notifier(queue, undefined, { whatsapp: true }),
      'request_approved',
    );
    expect(n.whatsapp).toMatchObject({ status: 'skipped', lastError: 'no_queue' });
  });
});
