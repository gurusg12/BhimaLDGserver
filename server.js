import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import express from 'express';
import { env } from './config/env.js';
import { initMasterDatabase, closeAllDatabases } from './config/database.js';
import { createApp } from './app.js';
import { logger } from './utils/logger.js';

async function startServer() {
  initMasterDatabase();
  const app = createApp();

  const clientDistDir = path.resolve(env.WORKSPACE_ROOT, 'client/dist');

  if (!env.IS_PROD && !env.IS_TEST && process.env.DISABLE_EMBEDDED_VITE !== 'true') {
    const viteConfigPath = path.resolve(env.WORKSPACE_ROOT, 'client/vite.config.js');
    const clientPkgPath = path.resolve(env.WORKSPACE_ROOT, 'client/package.json');
    if (fs.existsSync(viteConfigPath) && fs.existsSync(clientPkgPath)) {
      try {
        // Resolve Vite from client/ dependencies for unified single-origin preview on PORT 3000
        const clientRequire = createRequire(clientPkgPath);
        const viteEntryPath = clientRequire.resolve('vite');
        const { createServer: createViteServer } = await import(pathToFileURL(viteEntryPath).href);
        const vite = await createViteServer({
          configFile: viteConfigPath,
          server: { middlewareMode: true },
          appType: 'spa',
        });
        app.use(vite.middlewares);
      } catch (err) {
        if (err?.code === 'ERR_MODULE_NOT_FOUND' || err?.code === 'MODULE_NOT_FOUND') {
          logger.info('Running in standalone API mode (start client separately with "cd client && npm run dev")');
        } else {
          throw err;
        }
      }
    }
  } else if (fs.existsSync(clientDistDir)) {
    app.use(express.static(clientDistDir, { index: false }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      return res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  }

  const server = app.listen(env.PORT, '0.0.0.0', () => {
    logger.info(`BimaLedger server listening on http://0.0.0.0:${env.PORT}`, {
      env: env.NODE_ENV,
      dataDir: env.DATA_DIR,
    });
  });

  const shutdown = (signal) => {
    logger.info(`Received ${signal}, shutting down cleanly`);
    server.close(() => {
      closeAllDatabases();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((err) => {
  logger.error('Failed to start server', { message: err.message, stack: err.stack });
  process.exit(1);
});
