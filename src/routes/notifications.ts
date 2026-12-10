import { Router } from 'express';
import { isValidObjectId } from 'mongoose';
import { notificationSchema, type NotificationDto } from '../contract';
import type { Env } from '../config/env';
import { HttpError } from '../lib/http-error';
import { requireAuth } from '../middleware/auth';
import { Notification } from '../models/notification';

const notFound = () => new HttpError(404, 'Notification not found', 'notification_not_found');

const toDto = (n: InstanceType<typeof Notification>): NotificationDto =>
  notificationSchema.parse({
    id: n.id,
    type: n.type,
    payload: n.payload,
    readAt: n.readAt ? n.readAt.toISOString() : null,
    createdAt: n.createdAt.toISOString(),
  });

const unreadCount = (userId: string) => Notification.countDocuments({ userId, readAt: null });

export function notificationsRouter(env: Env): Router {
  const router = Router();
  router.use(requireAuth(env));

  router.get('/', async (req, res) => {
    const userId = req.user!.id;
    const limit = Math.min(
      Math.max(Number.parseInt(String(req.query.limit ?? '20'), 10) || 20, 1),
      50,
    );
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    if (cursor !== undefined && !isValidObjectId(cursor)) {
      throw new HttpError(400, 'Invalid cursor', 'validation_error');
    }
    // _id is time-ordered, so it is a stable cursor.
    const rows = await Notification.find({ userId, ...(cursor ? { _id: { $lt: cursor } } : {}) })
      .sort({ _id: -1 })
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    res.json({
      items: page.map(toDto),
      nextCursor: rows.length > limit ? page[page.length - 1]!.id : null,
      unreadCount: await unreadCount(userId),
    });
  });

  router.get('/unread-count', async (req, res) => {
    res.json({ unreadCount: await unreadCount(req.user!.id) });
  });

  router.post('/read-all', async (req, res) => {
    await Notification.updateMany({ userId: req.user!.id, readAt: null }, { readAt: new Date() });
    res.json({ unreadCount: 0 });
  });

  router.post('/:id/read', async (req, res) => {
    const id = req.params.id;
    if (typeof id !== 'string' || !isValidObjectId(id)) throw notFound();
    const userId = req.user!.id;
    const own = await Notification.exists({ _id: id, userId });
    if (!own) throw notFound(); // someone else's notification looks the same as a missing one
    await Notification.updateOne({ _id: id, userId, readAt: null }, { readAt: new Date() });
    res.json({ unreadCount: await unreadCount(userId) });
  });

  return router;
}
