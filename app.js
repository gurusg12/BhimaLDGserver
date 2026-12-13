
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';

import { env } from './config/env.js';
import { getMasterDb, checkDatabaseIntegrity } from './config/database.js';

import { apiRateLimiter } from './middleware/rateLimiter.js';
import {
  errorHandler,
  notFoundHandler,
} from './middleware/errorHandler.js';

// Routes
import authRoutes from './modules/auth/auth.routes.js';
import superAdminRoutes from './modules/super-admin/superAdmin.routes.js';
import usersRoutes from './modules/users/users.routes.js';
import settingsRoutes from './modules/settings/settings.routes.js';
import customersRoutes from './modules/customers/customers.routes.js';
import policiesRoutes from './modules/policies/policies.routes.js';
import collectionsRoutes from './modules/collections/collections.routes.js';
import incomeRoutes from './modules/income/income.routes.js';
import expensesRoutes from './modules/expenses/expenses.routes.js';
import commissionsRoutes from './modules/commissions/commissions.routes.js';
import claimsRoutes from './modules/claims/claims.routes.js';
import loansRoutes from './modules/loans/loans.routes.js';
import maturityRoutes from './modules/maturity/maturity.routes.js';
import notificationsRoutes from './modules/notifications/notifications.routes.js';
import reportsRoutes from './modules/reports/reports.routes.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // 1. Security headers
  app.use(
    helmet({
      frameguard: false,
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
    })
  );

  // 2. CORS configuration
  const allowedOrigins = new Set(
    [
      ...env.CORS_ORIGIN
        .split(',')
        .map((origin) => origin.trim().replace(/\/+$/, ''))
        .filter(Boolean),

      env.APP_URL?.trim().replace(/\/+$/, ''),
      `http://localhost:${env.PORT}`,
      'http://localhost:5173',
    ].filter(Boolean)
  );

  app.use(
    cors({
      // origin(origin, callback) {
      //   // Allow requests without an Origin header
      //   if (!origin) {
      //     return callback(null, true);
      //   }

      //   const normalizedOrigin = origin.replace(/\/+$/, '');

      //   if (allowedOrigins.has(normalizedOrigin)) {
      //     return callback(null, true);
      //   }

      //   // Allow local development origins
      //   try {
      //     const parsed = new URL(normalizedOrigin);

      //     if (
      //       parsed.hostname === 'localhost' ||
      //       parsed.hostname === '127.0.0.1'
      //     ) {
      //       return callback(null, true);
      //     }
      //   } catch {
      //     return callback(new Error('Invalid request origin'));
      //   }

      //   return callback(new Error('Origin not allowed by CORS'));
      // },
 
      origin(origin, callback) {
  console.log('[CORS DEBUG]', {
    receivedOrigin: origin,
    allowedOrigins: [...allowedOrigins],
    isAllowed: origin ? allowedOrigins.has(origin) : true,
  });

  if (!origin) {
    return callback(null, true);
  }

  const normalizedOrigin = origin.replace(/\/+$/, '');

  if (allowedOrigins.has(normalizedOrigin)) {
    return callback(null, true);
  }

  return callback(new Error('Origin not allowed by CORS'));
},
      credentials: true,

      methods: [
        'GET',
        'POST',
        'PUT',
        'PATCH',
        'DELETE',
        'OPTIONS',
      ],

      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Requested-With',
      ],

      optionsSuccessStatus: 204,
    })
  );

  // 3. Request parsers
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  // 4. API rate limiter
  app.use('/api', apiRateLimiter);

  // 5. Health check
  app.get('/api/health', (_req, res) => {
    const db = getMasterDb();
    const integrity = checkDatabaseIntegrity(db);

    return res.status(integrity.ok ? 200 : 503).json({
      success: integrity.ok,
      status: integrity.ok ? 'healthy' : 'degraded',
      database: integrity.ok ? 'ok' : 'error',
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  // 6. API routes
  app.use('/api/auth', authRoutes);
  app.use('/api/super-admin', superAdminRoutes);
  app.use('/api/users', usersRoutes);
  app.use('/api/firm', settingsRoutes);
  app.use('/api/customers', customersRoutes);
  app.use('/api/policies', policiesRoutes);
  app.use('/api/collections', collectionsRoutes);
  app.use('/api/income', incomeRoutes);
  app.use('/api/expenses', expensesRoutes);
  app.use('/api/commissions', commissionsRoutes);
  app.use('/api/claims', claimsRoutes);
  app.use('/api/loans', loansRoutes);
  app.use('/api/maturity', maturityRoutes);
  app.use('/api/notifications', notificationsRoutes);
  app.use('/api/reports', reportsRoutes);

  // 7. Unknown API routes
  app.use('/api', notFoundHandler);

  // 8. Global error handler
  app.use(errorHandler);

  return app;
}
