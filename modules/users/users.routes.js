import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { resolveTenant } from '../../middleware/tenant.js';
import { requirePermission } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { ALL_PERMISSIONS, PERMISSIONS } from '../../utils/permissions.js';
import { parsePagination, sendPaginated, sendSuccess } from '../../utils/response.js';
import { badRequest } from '../../utils/errors.js';
import * as usersService from './users.service.js';
import { createUserSchema, updateUserSchema } from './users.validation.js';

const router = Router();
router.use(authenticate, resolveTenant);

router.get('/permissions-catalog', requirePermission(PERMISSIONS.USERS_READ), (_req, res) => {
  return sendSuccess(res, ALL_PERMISSIONS);
});

router.get('/', requirePermission(PERMISSIONS.USERS_READ), (req, res, next) => {
  try {
    const { page, limit } = parsePagination(req.query, 25);
    const { items, total } = usersService.listUsers(req.tenant.db, {
      search: req.query.search || '',
      role: req.query.role || '',
      status: req.query.status || '',
      page,
      limit,
    });
    return sendPaginated(res, items, total, page, limit);
  } catch (err) {
    return next(err);
  }
});

router.post('/', requirePermission(PERMISSIONS.USERS_WRITE), validate(createUserSchema), (req, res, next) => {
  try {
    const created = usersService.createUser(req.tenant, req.body, req.ip);
    return sendSuccess(res, created, 'Team member created', 201);
  } catch (err) {
    return next(err);
  }
});

router.put('/:id', requirePermission(PERMISSIONS.USERS_WRITE), validate(updateUserSchema), (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid user ID');
    const updated = usersService.updateUser(req.tenant, id, req.body, req.ip);
    return sendSuccess(res, updated, 'Team member updated');
  } catch (err) {
    return next(err);
  }
});

export default router;
