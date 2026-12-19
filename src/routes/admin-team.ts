import { Router } from 'express';
import {
  createTaskSchema,
  putStaffTargetSchema,
  staffTargetResponseSchema,
  staffTargetsQuerySchema,
  staffTargetsSchema,
  taskResponseSchema,
  tasksQuerySchema,
  tasksResponseSchema,
  updateTaskSchema,
} from '../contract';
import type { AppContext } from '../context';
import { requireAuth, requireRole } from '../middleware/auth';
import { writeLimit } from '../services/feed/write-limit';
import { deleteStaffTarget, listStaffTargets, putStaffTarget } from '../services/team/targets';
import { createTask, deleteTask, listTasks, taskDtos, updateTask } from '../services/team/tasks';

/** Staff targets (owner) and the task board (owner and admin), task 9. Mounted at /admin. */
export function adminTeamRouter(ctx: AppContext): Router {
  const router = Router();
  const limit = writeLimit(120);
  const owner = [requireAuth(ctx.env), requireRole('owner'), limit];
  const staff = [requireAuth(ctx.env), requireRole('owner', 'admin'), limit];

  router.get('/staff-targets', ...owner, async (req, res) => {
    const { month } = staffTargetsQuerySchema.parse(req.query);
    res.json(staffTargetsSchema.parse({ targets: await listStaffTargets(month, ctx.clock()) }));
  });
  router.put('/staff-targets', ...owner, async (req, res) => {
    const input = putStaffTargetSchema.parse(req.body);
    const target = await putStaffTarget(req.user!, input, ctx.clock());
    res.json(staffTargetResponseSchema.parse({ target }));
  });
  router.delete('/staff-targets/:id', ...owner, async (req, res) => {
    await deleteStaffTarget(req.user!, String(req.params.id));
    res.status(204).end();
  });

  router.get('/tasks', ...staff, async (req, res) => {
    const rows = await listTasks(tasksQuerySchema.parse(req.query));
    res.json(tasksResponseSchema.parse({ tasks: await taskDtos(rows, ctx.clock()) }));
  });
  router.post('/tasks', ...staff, async (req, res) => {
    const { row, created } = await createTask(req.user!, createTaskSchema.parse(req.body));
    const [task] = await taskDtos([row], ctx.clock());
    res.status(created ? 201 : 200).json(taskResponseSchema.parse({ task }));
  });
  router.patch('/tasks/:id', ...staff, async (req, res) => {
    const row = await updateTask(
      req.user!,
      String(req.params.id),
      updateTaskSchema.parse(req.body),
      ctx.clock(),
    );
    const [task] = await taskDtos([row], ctx.clock());
    res.json(taskResponseSchema.parse({ task }));
  });
  router.delete('/tasks/:id', ...staff, async (req, res) => {
    await deleteTask(req.user!, String(req.params.id));
    res.status(204).end();
  });

  return router;
}
