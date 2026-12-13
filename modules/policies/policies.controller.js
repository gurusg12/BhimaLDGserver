import { parsePagination, sendPaginated, sendSuccess } from '../../utils/response.js';
import { badRequest } from '../../utils/errors.js';
import * as service from './policies.service.js';

export function list(req, res, next) {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { items, total } = service.listPolicies(req.tenant.db, {
      search: req.query.search || '',
      status: req.query.status || '',
      customerId: req.query.customerId || null,
      mode: req.query.mode || '',
      dueBefore: req.query.dueBefore || '',
      limit,
      offset,
    });
    return sendPaginated(res, items, total, page, limit);
  } catch (err) {
    return next(err);
  }
}

export function getById(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid policy ID');
    return sendSuccess(res, service.getPolicyDetail(req.tenant.db, id));
  } catch (err) {
    return next(err);
  }
}

export function create(req, res, next) {
  try {
    const created = service.createPolicy(req.tenant, req.body, req.ip);
    return sendSuccess(res, created, 'Policy created', 201);
  } catch (err) {
    return next(err);
  }
}

export function update(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid policy ID');
    const updated = service.updatePolicy(req.tenant, id, req.body, req.ip);
    return sendSuccess(res, updated, 'Policy updated');
  } catch (err) {
    return next(err);
  }
}

export function activate(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid policy ID');
    const activated = service.activatePolicy(req.tenant, id, req.ip);
    return sendSuccess(res, activated, 'Policy activated');
  } catch (err) {
    return next(err);
  }
}

export function updateStatus(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid policy ID');
    const updated = service.changePolicyStatus(req.tenant, id, req.body, req.ip);
    return sendSuccess(res, updated, 'Policy status updated');
  } catch (err) {
    return next(err);
  }
}
