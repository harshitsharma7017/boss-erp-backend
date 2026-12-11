export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
    /** Extra machine-readable fields merged into the error body, e.g. { reason }. */
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'HttpError';
  }

  static badRequest(message = 'Bad request') {
    return new HttpError(400, message, 'bad_request');
  }
  static unauthorized(message = 'Not authenticated') {
    return new HttpError(401, message, 'unauthorized');
  }
  static forbidden(message = 'Forbidden') {
    return new HttpError(403, message, 'forbidden');
  }
  static conflict(message = 'Conflict') {
    return new HttpError(409, message, 'conflict');
  }
  static notFound(message = 'Not found') {
    return new HttpError(404, message, 'not_found');
  }
}
