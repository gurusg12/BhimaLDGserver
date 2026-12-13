import { parsePagination, sendPaginated, sendSuccess } from '../../utils/response.js';
import { badRequest } from '../../utils/errors.js';
import * as service from './collections.service.js';

export function list(req, res, next) {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { items, total, aggregates } = service.listCollections(req.tenant.db, {
      search: req.query.search || '',
      remittanceStatus: req.query.remittanceStatus || '',
      status: req.query.status || '',
      policyId: req.query.policyId || null,
      customerId: req.query.customerId || null,
      fromDate: req.query.fromDate || '',
      toDate: req.query.toDate || '',
      limit,
      offset,
    });
    return sendSuccess(res, { items, aggregates }, 'Success', 200, {
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) {
    return next(err);
  }
}

export function getReceipt(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid collection ID');
    return sendSuccess(res, service.getReceipt(req.tenant, id));
  } catch (err) {
    return next(err);
  }
}

export function create(req, res, next) {
  try {
    const created = service.createCollection(req.tenant, req.body, req.ip);
    return sendSuccess(res, created, 'Premium collection receipt recorded', 201);
  } catch (err) {
    return next(err);
  }
}

export function updateRemittance(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid collection ID');
    const updated = service.updateRemittance(req.tenant, id, req.body, req.ip);
    return sendSuccess(res, updated, 'Remittance status updated');
  } catch (err) {
    return next(err);
  }
}

export function reverse(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid collection ID');
    const reversed = service.reverseCollection(req.tenant, id, req.body, req.ip);
    return sendSuccess(res, reversed, 'Collection receipt reversed');
  } catch (err) {
    return next(err);
  }
}
