import { Router } from 'express';
import {
  batchResponseSchema,
  catalogSchema,
  createBatchSchema,
  createModeSchema,
  createOfferSchema,
  createMemberResponseSchema,
  createMemberWithMembershipSchema,
  createMembershipSchema,
  memberDetailSchema,
  membersPageSchema,
  membersQuerySchema,
  createPlanSchema,
  membershipResponseSchema,
  paymentResponseSchema,
  paymentsPageSchema,
  paymentsQuerySchema,
  receiptSchema,
  recordPaymentSchema,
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
import { membershipSummary, paymentRows } from '../services/finance/dto';
import {
  consoleList,
  createMemberWithMembership,
  memberDetail,
  userListItem,
} from '../services/finance/members';
import {
  createMembership,
  updateMembership,
  voidMembership,
} from '../services/finance/memberships';
import { listPayments, receiptFor, recordPayment, voidPayment } from '../services/finance/payments';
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

  // Payments

  const paymentBody = async (out: {
    payment: Parameters<typeof paymentRows>[0][number];
    membership: Parameters<typeof membershipSummary>[0];
  }) =>
    paymentResponseSchema.parse({
      payment: (await paymentRows([out.payment]))[0],
      membership: await membershipSummary(out.membership, today()),
    });

  router.post('/memberships/:id/payments', ...staff, async (req, res) => {
    const input = recordPaymentSchema.parse(req.body);
    const out = await recordPayment(req.user!, String(req.params.id), input, ctx.clock());
    res.status(out.created ? 201 : 200).json(await paymentBody(out));
  });

  router.post('/payments/:id/void', ...owner, async (req, res) => {
    const { reason } = voidSchema.parse(req.body);
    const out = await voidPayment(req.user!, String(req.params.id), reason, ctx.clock());
    res.json(await paymentBody(out));
  });

  router.get('/payments', ...staff, async (req, res) => {
    const query = paymentsQuerySchema.parse(req.query);
    const page = await listPayments(req.user!, query, ctx.clock());
    res.json(
      paymentsPageSchema.parse({
        payments: await paymentRows(page.rows),
        totalPaise: page.totalPaise,
        nextCursor: page.nextCursor,
      }),
    );
  });

  router.get('/payments/:id/receipt', ...staff, async (req, res) => {
    res.json(receiptSchema.parse(await receiptFor(String(req.params.id))));
  });

  // Members console

  router.get('/members', ...staff, async (req, res) => {
    const query = membersQuerySchema.parse(req.query);
    const page = await consoleList(query, ctx.clock());
    res.json(membersPageSchema.parse({ members: page.rows, nextCursor: page.nextCursor }));
  });

  router.post('/members', ...staff, async (req, res) => {
    const actor = req.user!;
    const input = createMemberWithMembershipSchema.parse(req.body);
    const out = await createMemberWithMembership(actor, input, ctx.clock());
    res.status(201).json(
      createMemberResponseSchema.parse({
        user: userListItem(out.user, actor),
        temporaryPassword: out.temporaryPassword,
        membership: out.membership ? await membershipSummary(out.membership, today()) : null,
        payment: out.payment ? (await paymentRows([out.payment]))[0] : null,
        warnings: out.warnings,
      }),
    );
  });

  router.get('/members/:id', ...staff, async (req, res) => {
    res.json(
      memberDetailSchema.parse(await memberDetail(req.user!, String(req.params.id), ctx.clock())),
    );
  });

  return router;
}
