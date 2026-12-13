import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { env } from '../config/env.js';

export function notFoundHandler(req, res) {
  return res.status(404).json({
    success: false,
    code: 'NOT_FOUND',
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

export function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      success: false,
      code: err.code,
      message: err.message,
      ...(err.details ? { details: err.details } : {}),
    });
  }

  // Handle SQLite constraint errors cleanly without leaking raw SQL
  if (err && typeof err.code === 'string' && err.code.startsWith('SQLITE_CONSTRAINT')) {
    let message = 'Database constraint violation';
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      message = 'A record with this unique value already exists';
    } else if (err.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
      message = 'Operation blocked because dependent records exist or referenced record is missing';
    }
    return res.status(409).json({
      success: false,
      code: err.code,
      message,
    });
  }

  logger.error('Unhandled API error', {
    method: req.method,
    url: req.originalUrl,
    message: err?.message,
    stack: env.IS_PROD ? undefined : err?.stack,
  });

  return res.status(500).json({
    success: false,
    code: 'INTERNAL_SERVER_ERROR',
    message: 'An unexpected server error occurred',
  });
}
