import { Router } from 'express';
import {
  batchResponseSchema,
  catalogSchema,
  createBatchSchema,
  createModeSchema,
  createOfferSchema,
  createMembershipSchema,
  createPlanSchema,
  membershipResponseSchema,
  voidSchema,
  updateMembershipSchema,
  modeResponseSchema,
  offerResponseSchema,
  planResponseSchema,
  updateBatchSchema,
  updateModeSchema,
  updateOfferSchema,
  updatePlanSchema,
} from '../contract';
import type { AppContext } from '../context';
import { todayIst } from '../domain/roster-rules';
import { requireAuth, requireRole } from '../middleware/auth';
import { writeLimit } from '../services/feed/write-limit';
import { membershipSummary } from '../services/finance/dto';
import {
  createMembership,
  updateMembership,
  voidMembership,
} from '../services/finance/memberships';
import {
  batchResponse,
  createBatch,
  createMode,
  createOffer,
  createPlan,
  loadCatalog,
  modeResponse,
  offerDto,
  planDto,
  updateBatch,
  updateMode,
  updateOffer,
  updatePlan,
} from '../services/finance/catalog';

/**
 * Owner and admin: the sales side of the gym (catalog, memberships, payments, trainer load). Mounted
 * at /admin. Money is integer paise. Guards are per route because other routers share the mount.
 */
export function adminFinanceRouter(ctx: AppContext): Router {
  const router = Router();
  const limit = writeLimit(120);
  const staff = [requireAuth(ctx.env), requireRole('owner', 'admin'), limit];
  const owner = [requireAuth(ctx.env), requireRole('owner'), limit];
  const today = () => todayIst(ctx.clock());

  // Catalog

  router.get('/catalog', ...staff, async (_req, res) => {
    res.json(catalogSchema.parse(await loadCatalog(today())));
  });

  router.post('/modes', ...owner, async (req, res) => {
    const { row, created } = await createMode(req.user!, createModeSchema.parse(req.body));
    res
      .status(created ? 201 : 200)
      .json(modeResponseSchema.parse({ mode: await modeResponse(row) }));
  });
  router.patch('/modes/:id', ...owner, async (req, res) => {
    const row = await updateMode(
      req.user!,
      String(req.params.id),
      updateModeSchema.parse(req.body),
    );
    res.json(modeResponseSchema.parse({ mode: await modeResponse(row) }));
  });

  router.post('/plans', ...owner, async (req, res) => {
    const { row, created } = await createPlan(req.user!, createPlanSchema.parse(req.body));
    res.status(created ? 201 : 200).json(planResponseSchema.parse({ plan: planDto(row) }));
  });
  router.patch('/plans/:id', ...owner, async (req, res) => {
    const row = await updatePlan(
      req.user!,
      String(req.params.id),
      updatePlanSchema.parse(req.body),
    );
    res.json(planResponseSchema.parse({ plan: planDto(row) }));
  });

  router.post('/batches', ...owner, async (req, res) => {
    const { row, created } = await createBatch(req.user!, createBatchSchema.parse(req.body));
    res
      .status(created ? 201 : 200)
      .json(batchResponseSchema.parse({ batch: await batchResponse(row, today()) }));
  });
  router.patch('/batches/:id', ...owner, async (req, res) => {
    const row = await updateBatch(
      req.user!,
      String(req.params.id),
      updateBatchSchema.parse(req.body),
    );
    res.json(batchResponseSchema.parse({ batch: await batchResponse(row, today()) }));
  });

  router.post('/offers', ...owner, async (req, res) => {
    const { row, created } = await createOffer(req.user!, createOfferSchema.parse(req.body));
    res.status(created ? 201 : 200).json(offerResponseSchema.parse({ offer: offerDto(row) }));
  });
  router.patch('/offers/:id', ...owner, async (req, res) => {
    const row = await updateOffer(
      req.user!,
      String(req.params.id),
      updateOfferSchema.parse(req.body),
    );
    res.json(offerResponseSchema.parse({ offer: offerDto(row) }));
  });

  // Memberships

  router.post('/memberships', ...staff, async (req, res) => {
    const input = createMembershipSchema.parse(req.body);
    const { row, warnings, created } = await createMembership(req.user!, input, ctx.clock());
    res.status(created ? 201 : 200).json(
      membershipResponseSchema.parse({
        membership: await membershipSummary(row, today()),
        warnings,
      }),
    );
  });

  router.patch('/memberships/:id', ...staff, async (req, res) => {
    const input = updateMembershipSchema.parse(req.body);
    const { row, warnings } = await updateMembership(
      req.user!,
      String(req.params.id),
      input,
      ctx.clock(),
    );
    res.json(
      membershipResponseSchema.parse({
        membership: await membershipSummary(row, today()),
        warnings,
      }),
    );
  });

  router.post('/memberships/:id/void', ...owner, async (req, res) => {
    const { reason } = voidSchema.parse(req.body);
    const row = await voidMembership(req.user!, String(req.params.id), reason, ctx.clock());
    res.json(
      membershipResponseSchema.parse({
        membership: await membershipSummary(row, today()),
        warnings: [],
      }),
    );
  });

  return router;
}
