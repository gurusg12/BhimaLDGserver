export class AppError extends Error {
  constructor(message, statusCode = 400, code = 'BAD_REQUEST', details = null) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function notFound(message = 'Resource not found') {
  return new AppError(message, 404, 'NOT_FOUND');
}

export function unauthorized(message = 'Authentication required') {
  return new AppError(message, 401, 'UNAUTHORIZED');
}

export function forbidden(message = 'Insufficient permissions') {
  return new AppError(message, 403, 'FORBIDDEN');
}

export function conflict(message = 'Resource conflict') {
  return new AppError(message, 409, 'CONFLICT');
}

export function badRequest(message = 'Invalid request', details = null) {
  return new AppError(message, 400, 'BAD_REQUEST', details);
}
