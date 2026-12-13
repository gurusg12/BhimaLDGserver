import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(SERVER_ROOT, '..');

dotenv.config({ path: path.resolve(SERVER_ROOT, '.env') });

const ephemeralJwtSecret = crypto.randomBytes(32).toString('hex');

function resolveWithin(baseDir, targetPath, fallbackSubdir) {
  const candidate = targetPath ? path.resolve(baseDir, targetPath) : path.resolve(baseDir, fallbackSubdir);
  const normalizedBase = path.resolve(baseDir);
  if (candidate !== normalizedBase && !candidate.startsWith(normalizedBase + path.sep)) {
    throw new Error(`Configured path escapes server root: ${targetPath}`);
  }
  return candidate;
}

export const env = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  IS_PROD: process.env.NODE_ENV === 'production',
  IS_TEST: process.env.NODE_ENV === 'test',
  PORT: Number(process.env.PORT || 3000),
  APP_URL: process.env.APP_URL || 'http://localhost:3000',
  CORS_ORIGIN: process.env.CORS_ORIGIN || process.env.APP_URL || 'http://localhost:3000',
  JWT_SECRET: process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16
    ? process.env.JWT_SECRET.trim()
    : ephemeralJwtSecret,
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '8h',
  BCRYPT_ROUNDS: Math.min(14, Math.max(8, Number(process.env.BCRYPT_ROUNDS || 10))),
  SUPER_ADMIN_EMAIL: (process.env.SUPER_ADMIN_EMAIL || '').trim().toLowerCase(),
  SUPER_ADMIN_PASSWORD: process.env.SUPER_ADMIN_PASSWORD || '',
  SUPER_ADMIN_NAME: (process.env.SUPER_ADMIN_NAME || 'Platform Administrator').trim(),
  SERVER_ROOT,
  WORKSPACE_ROOT,
  DATA_DIR: resolveWithin(SERVER_ROOT, process.env.DATA_DIR, 'database/data'),
  BACKUP_DIR: resolveWithin(SERVER_ROOT, process.env.BACKUP_DIR, 'database/backups'),
  RATE_LIMIT_WINDOW_MS: Number(process.env.RATE_LIMIT_WINDOW_MS || 15 * 60 * 1000),
  RATE_LIMIT_MAX_REQUESTS: Number(process.env.RATE_LIMIT_MAX_REQUESTS || 500),
  AUTH_RATE_LIMIT_MAX: Number(process.env.AUTH_RATE_LIMIT_MAX || 40),
};
