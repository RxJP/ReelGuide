export interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function errorBody(
  code: string,
  message: string,
  details?: unknown
): ErrorBody {
  return {
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  };
}

export function badRequest(
  code: string,
  message: string,
  details?: unknown
): HttpError {
  return new HttpError(400, code, message, details);
}

export function unauthorized(
  message = 'Authentication required'
): HttpError {
  return new HttpError(401, 'UNAUTHORIZED', message);
}

export function forbidden(
  message = 'You do not have permission to perform this action'
): HttpError {
  return new HttpError(403, 'FORBIDDEN', message);
}

export function notFound(
  code = 'NOT_FOUND',
  message = 'Resource not found'
): HttpError {
  return new HttpError(404, code, message);
}

export function conflict(code: string, message: string): HttpError {
  return new HttpError(409, code, message);
}
