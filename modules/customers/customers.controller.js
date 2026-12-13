import { parsePagination, sendPaginated, sendSuccess } from '../../utils/response.js';
import { badRequest } from '../../utils/errors.js';
import * as service from './customers.service.js';

export function list(req, res, next) {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { items, total } = service.listCustomers(req.tenant.db, {
      search: req.query.search || '',
      status: req.query.status || '',
      kycStatus: req.query.kycStatus || '',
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
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid customer ID');
    return sendSuccess(res, service.getCustomerProfile(req.tenant.db, id));
  } catch (err) {
    return next(err);
  }
}

export function create(req, res, next) {
  try {
    const created = service.createCustomer(req.tenant, req.body, req.ip);
    return sendSuccess(res, created, 'Customer created', 201);
  } catch (err) {
    return next(err);
  }
}

export function update(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid customer ID');
    const updated = service.updateCustomer(req.tenant, id, req.body, req.ip);
    return sendSuccess(res, updated, 'Customer updated');
  } catch (err) {
    return next(err);
  }
}

export function remove(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid customer ID');
    const result = service.deleteCustomer(req.tenant, id, req.ip);
    return sendSuccess(res, result, 'Customer deleted');
  } catch (err) {
    return next(err);
  }
}
