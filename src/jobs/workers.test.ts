import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Notification } from '../models/notification';
import { closeTestDb, connectTestDb } from '../test/helpers';
import { runNotificationJob, type NotificationJobDeps } from './workers';

beforeAll(connectTestDb);
afterAll(closeTestDb);

const deps = () => {
  const warn = vi.fn();
  const d: NotificationJobDeps = {
    channels: [],
    sender: null,
    sendTo: [],
    logger: { warn, info: vi.fn() },
  };
  return { d, warn };
};
const make = () =>
  Notification.create({
    userId: new Types.ObjectId(),
    type: 'request_approved',
    payload: {},
    whatsapp: { status: 'pending', at: new Date() },
  });
const job = (name: string, id: string) => ({
  name,
  data: { notificationId: id },
  attemptsMade: 0,
  opts: {},
});

describe('runNotificationJob', () => {
  it('runs the handler for the job name only', async () => {
    const n = await make();
    await runNotificationJob(job('push', n.id), deps().d);
    let saved = (await Notification.findById(n.id))!;
    expect([saved.push!.status, saved.whatsapp!.status]).toEqual(['skipped', 'pending']);
    await runNotificationJob(job('whatsapp', n.id), deps().d);
    saved = (await Notification.findById(n.id))!;
    expect(saved.whatsapp!.status).toBe('skipped');
  });

  it('logs and ignores an unknown name', async () => {
    const n = await make();
    const { d, warn } = deps();
    await runNotificationJob(job('sms', n.id), d);
    expect(warn).toHaveBeenCalledWith({ job: 'sms' }, 'unknown notification job ignored');
    const saved = (await Notification.findById(n.id))!;
    expect([saved.push!.status, saved.whatsapp!.status]).toEqual(['pending', 'pending']);
  });
});
