import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { HttpError } from '../lib/http-error';

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(HttpError.notFound());
};

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'validation_error',
        message: 'Invalid request',
        issues: err.issues.map((i) => ({ path: i.path, message: i.message })),
      },
    });
    return;
  }
  if (err instanceof HttpError) {
    res
      .status(err.status)
      .json({ error: { code: err.code ?? 'error', message: err.message, ...err.details } });
    return;
  }
  const bodyParseError = (err as { type?: string } | null)?.type === 'entity.parse.failed';
  if (bodyParseError) {
    res.status(400).json({ error: { code: 'bad_request', message: 'Invalid JSON' } });
    return;
  }
  (req as { log?: { error: (e: unknown) => void } }).log?.error(err);
  res.status(500).json({ error: { code: 'internal', message: 'Something went wrong' } });
};
