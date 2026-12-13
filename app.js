import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { env } from './config/env.js';
import { getMasterDb, checkDatabaseIntegrity } from './config/database.js';
import { apiRateLimiter } from './middleware/rateLimiter.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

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

  // Security headers (cross-origin resource/embedder restrictions disabled for unrestricted API access)
  app.use(
    helmet({
      frameguard: false,
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: false,
      crossOriginOpenerPolicy: false,
    })
  );

  // Unrestricted CORS — allow requests from any origin, method, and header
  const openCors = cors({
    origin: true,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    optionsSuccessStatus: 204,
  });

  app.use(openCors);
  app.options('*', openCors);

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  app.use('/api', apiRateLimiter);

  // Health monitoring endpoint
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

  // Mount all REST API modules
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

  // Explicit 404 for unknown API paths
  app.use('/api', notFoundHandler);
  app.use(errorHandler);

  return app;
}
