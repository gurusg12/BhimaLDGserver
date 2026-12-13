import { parsePagination, sendPaginated, sendSuccess } from '../../utils/response.js';
import { badRequest } from '../../utils/errors.js';
import * as service from './superAdmin.service.js';
import * as backupService from '../../services/backupService.js';
import { logPlatformAudit } from '../../services/auditService.js';

export function getDashboard(_req, res, next) {
  try {
    return sendSuccess(res, service.getSuperAdminDashboard());
  } catch (err) {
    return next(err);
  }
}

export function listFirms(req, res, next) {
  try {
    const { page, limit } = parsePagination(req.query);
    const { items, total } = service.listFirms({
      search: req.query.search || '',
      status: req.query.status || '',
      page,
      limit,
    });
    return sendPaginated(res, items, total, page, limit);
  } catch (err) {
    return next(err);
  }
}

export function registerFirm(req, res, next) {
  try {
    const result = service.registerFirm(req.body, req.superAdmin, req.ip);
    return sendSuccess(res, result, 'Firm registered and tenant database provisioned', 201);
  } catch (err) {
    return next(err);
  }
}

export function getFirmDetails(req, res, next) {
  try {
    const firmId = Number(req.params.id);
    if (!Number.isInteger(firmId) || firmId <= 0) throw badRequest('Invalid firm ID');
    return sendSuccess(res, service.getFirmDetails(firmId));
  } catch (err) {
    return next(err);
  }
}

export function updateFirm(req, res, next) {
  try {
    const firmId = Number(req.params.id);
    if (!Number.isInteger(firmId) || firmId <= 0) throw badRequest('Invalid firm ID');
    const updated = service.updateFirm(firmId, req.body, req.superAdmin, req.ip);
    return sendSuccess(res, updated, 'Firm updated');
  } catch (err) {
    return next(err);
  }
}

export function updateFirmStatus(req, res, next) {
  try {
    const firmId = Number(req.params.id);
    if (!Number.isInteger(firmId) || firmId <= 0) throw badRequest('Invalid firm ID');
    const updated = service.updateFirmStatus(firmId, req.body, req.superAdmin, req.ip);
    return sendSuccess(res, updated, `Firm status changed to ${updated.status}`);
  } catch (err) {
    return next(err);
  }
}

export function listPlans(_req, res, next) {
  try {
    return sendSuccess(res, service.listPlans());
  } catch (err) {
    return next(err);
  }
}

export function assignSubscription(req, res, next) {
  try {
    const firmId = Number(req.params.id);
    if (!Number.isInteger(firmId) || firmId <= 0) throw badRequest('Invalid firm ID');
    const sub = service.assignSubscription(firmId, req.body, req.superAdmin, req.ip);
    return sendSuccess(res, sub, 'Subscription updated', 201);
  } catch (err) {
    return next(err);
  }
}

export function listAuditLogs(req, res, next) {
  try {
    const { page, limit } = parsePagination(req.query, 30);
    const { items, total } = service.listPlatformAuditLogs({
      page,
      limit,
      action: req.query.action || '',
    });
    return sendPaginated(res, items, total, page, limit);
  } catch (err) {
    return next(err);
  }
}

export function listBackups(req, res, next) {
  try {
    const firmId = req.query.firmId ? Number(req.query.firmId) : null;
    return sendSuccess(res, backupService.listBackups({ firmId }));
  } catch (err) {
    return next(err);
  }
}

export async function createBackup(req, res, next) {
  try {
    const { scope, firmId } = req.body;
    const result = scope === 'firm'
      ? await backupService.createTenantBackup(firmId)
      : await backupService.createMasterBackup();

    logPlatformAudit({
      actorType: 'super_admin',
      actorId: req.superAdmin.id,
      actorEmail: req.superAdmin.email,
      action: 'BACKUP_CREATED',
      entityType: 'backup',
      entityId: result.filename,
      details: { scope, firmId },
      ipAddress: req.ip,
    });
    return sendSuccess(res, result, 'Backup created and verified', 201);
  } catch (err) {
    return next(err);
  }
}

export async function restoreBackup(req, res, next) {
  try {
    const { scope, firmId, filename } = req.body;
    const result = scope === 'firm'
      ? await backupService.restoreTenantBackup(firmId, filename)
      : await backupService.restoreMasterBackup(filename);

    logPlatformAudit({
      actorType: 'super_admin',
      actorId: req.superAdmin.id,
      actorEmail: req.superAdmin.email,
      action: 'BACKUP_RESTORED',
      entityType: 'backup',
      entityId: filename,
      details: { scope, firmId },
      ipAddress: req.ip,
    });
    return sendSuccess(res, result, 'Database restored from backup');
  } catch (err) {
    return next(err);
  }
}
