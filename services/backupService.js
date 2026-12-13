import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { env } from '../config/env.js';
import {
  getMasterDb,
  getTenantDb,
  getTenantDbPath,
  getMasterDbPath,
  closeTenantDb,
  closeAllDatabases,
  initMasterDatabase,
  checkDatabaseIntegrity,
} from '../config/database.js';
import { AppError } from '../utils/errors.js';

const BACKUP_FILENAME_REGEX = /^(master|firm_[1-9]\d*)_\d{8}_\d{6}_[a-z0-9]{4}\.sqlite$/;

function makeTimestamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const suffix = Math.random().toString(36).slice(2, 6);
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}_${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}_${suffix}`;
}

function resolveBackupPath(filename) {
  if (!BACKUP_FILENAME_REGEX.test(filename)) {
    throw new AppError('Invalid backup filename', 400, 'INVALID_BACKUP_NAME');
  }
  const baseDir = path.resolve(env.BACKUP_DIR);
  const resolved = path.resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new AppError('Backup path traversal blocked', 400, 'INVALID_BACKUP_PATH');
  }
  return resolved;
}

export async function createMasterBackup() {
  fs.mkdirSync(env.BACKUP_DIR, { recursive: true });
  const db = getMasterDb();
  const filename = `master_${makeTimestamp()}.sqlite`;
  const targetPath = resolveBackupPath(filename);

  await db.backup(targetPath);

  const verifyDb = new Database(targetPath, { readonly: true });
  try {
    const check = checkDatabaseIntegrity(verifyDb);
    if (!check.ok) {
      fs.rmSync(targetPath, { force: true });
      throw new AppError('Master backup failed integrity verification', 500, 'BACKUP_CORRUPT');
    }
  } finally {
    verifyDb.close();
  }

  const stat = fs.statSync(targetPath);
  return {
    filename,
    scope: 'master',
    sizeBytes: stat.size,
    createdAt: stat.mtime.toISOString(),
  };
}

export async function createTenantBackup(firmId) {
  fs.mkdirSync(env.BACKUP_DIR, { recursive: true });
  const numericId = Number(firmId);
  const db = getTenantDb(numericId);
  const filename = `firm_${numericId}_${makeTimestamp()}.sqlite`;
  const targetPath = resolveBackupPath(filename);

  await db.backup(targetPath);

  const verifyDb = new Database(targetPath, { readonly: true });
  try {
    const check = checkDatabaseIntegrity(verifyDb);
    if (!check.ok) {
      fs.rmSync(targetPath, { force: true });
      throw new AppError('Tenant backup failed integrity verification', 500, 'BACKUP_CORRUPT');
    }
  } finally {
    verifyDb.close();
  }

  const stat = fs.statSync(targetPath);
  return {
    filename,
    scope: `firm_${numericId}`,
    firmId: numericId,
    sizeBytes: stat.size,
    createdAt: stat.mtime.toISOString(),
  };
}

export function listBackups({ firmId = null } = {}) {
  fs.mkdirSync(env.BACKUP_DIR, { recursive: true });
  const files = fs.readdirSync(env.BACKUP_DIR).filter((name) => BACKUP_FILENAME_REGEX.test(name));
  const prefix = firmId ? `firm_${Number(firmId)}_` : null;

  return files
    .filter((name) => (prefix ? name.startsWith(prefix) : true))
    .map((filename) => {
      const fullPath = resolveBackupPath(filename);
      const stat = fs.statSync(fullPath);
      const scope = filename.startsWith('master_') ? 'master' : filename.split('_').slice(0, 2).join('_');
      return {
        filename,
        scope,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function restoreTenantBackup(firmId, filename) {
  const numericId = Number(firmId);
  if (!filename.startsWith(`firm_${numericId}_`)) {
    throw new AppError('Backup file does not belong to this agency firm', 403, 'BACKUP_SCOPE_MISMATCH');
  }
  const sourcePath = resolveBackupPath(filename);
  if (!fs.existsSync(sourcePath)) {
    throw new AppError('Backup file not found', 404, 'BACKUP_NOT_FOUND');
  }

  // Verify backup integrity before touching live tenant DB
  const verifyDb = new Database(sourcePath, { readonly: true });
  try {
    const check = checkDatabaseIntegrity(verifyDb);
    if (!check.ok) {
      throw new AppError('Selected backup file failed integrity check', 400, 'BACKUP_CORRUPT');
    }
  } finally {
    verifyDb.close();
  }

  // Create a safety snapshot before overwriting
  await createTenantBackup(numericId);

  const livePath = getTenantDbPath(numericId);
  closeTenantDb(numericId);

  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(livePath + suffix)) {
      fs.rmSync(livePath + suffix, { force: true });
    }
  }
  fs.copyFileSync(sourcePath, livePath);

  const restoredDb = getTenantDb(numericId);
  const postCheck = checkDatabaseIntegrity(restoredDb);
  if (!postCheck.ok) {
    throw new AppError('Restored database failed post-restore integrity check', 500, 'RESTORE_FAILED');
  }

  return { restoredFrom: filename, firmId: numericId, integrity: 'ok' };
}

export async function restoreMasterBackup(filename) {
  if (!filename.startsWith('master_')) {
    throw new AppError('Selected file is not a master database backup', 400, 'BACKUP_SCOPE_MISMATCH');
  }
  const sourcePath = resolveBackupPath(filename);
  if (!fs.existsSync(sourcePath)) {
    throw new AppError('Backup file not found', 404, 'BACKUP_NOT_FOUND');
  }

  const verifyDb = new Database(sourcePath, { readonly: true });
  try {
    const check = checkDatabaseIntegrity(verifyDb);
    if (!check.ok) {
      throw new AppError('Selected backup failed integrity check', 400, 'BACKUP_CORRUPT');
    }
  } finally {
    verifyDb.close();
  }

  await createMasterBackup();
  const livePath = getMasterDbPath();
  closeAllDatabases();

  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(livePath + suffix)) {
      fs.rmSync(livePath + suffix, { force: true });
    }
  }
  fs.copyFileSync(sourcePath, livePath);
  const db = initMasterDatabase();
  const postCheck = checkDatabaseIntegrity(db);
  return { restoredFrom: filename, integrity: postCheck.ok ? 'ok' : 'failed' };
}
