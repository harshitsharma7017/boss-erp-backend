import { Router } from 'express';
import {
  customProgressSchema,
  moveTaskSchema,
  myWorkQuerySchema,
  myWorkSchema,
  openTaskCountSchema,
  staffTargetResponseSchema,
  taskResponseSchema,
} from '../contract';
import type { AppContext } from '../context';
import { todayIst } from '../domain/roster-rules/week';
import { requireAuth, requireRole } from '../middleware/auth';
import { writeLimit } from '../services/feed/write-limit';
import { ownTargets, setCustomProgress } from '../services/team/targets';
import { moveOwnTask, openTaskCount, ownTasks, taskDtos } from '../services/team/tasks';

/** An admin's or trainer's own targets and tasks (task 9). The owner has no work view. Mounted at /staff. */
export function staffWorkRouter(ctx: AppContext): Router {
  const router = Router();
  const mine = [requireAuth(ctx.env), requireRole('admin', 'trainer'), writeLimit(120)];

  router.get('/me/work', ...mine, async (req, res) => {
    const now = ctx.clock();
    const month = myWorkQuerySchema.parse(req.query).month ?? todayIst(now).slice(0, 7);
    const [targets, tasks] = await Promise.all([
      ownTargets(req.user!.id, month, now),
      ownTasks(req.user!.id),
    ]);
    res.json(myWorkSchema.parse({ month, targets, tasks: await taskDtos(tasks, now) }));
  });

  router.get('/me/tasks/open-count', ...mine, async (req, res) => {
    res.json(openTaskCountSchema.parse({ count: await openTaskCount(req.user!.id) }));
  });

  router.post('/me/tasks/:id/status', ...mine, async (req, res) => {
    const now = ctx.clock();
    const { status } = moveTaskSchema.parse(req.body);
    const row = await moveOwnTask(req.user!, String(req.params.id), status, now);
    const [task] = await taskDtos([row], now);
    res.json(taskResponseSchema.parse({ task }));
  });

  router.patch('/me/targets/:id/progress', ...mine, async (req, res) => {
    const { manualProgress } = customProgressSchema.parse(req.body);
    const target = await setCustomProgress(
      req.user!,
      String(req.params.id),
      manualProgress,
      ctx.clock(),
    );
    res.json(staffTargetResponseSchema.parse({ target }));
  });

  return router;
}
