import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { resolveTenant } from '../../middleware/tenant.js';
import { requirePermission } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { PERMISSIONS } from '../../utils/permissions.js';
import * as controller from './customers.controller.js';
import { customerSchema, updateCustomerSchema } from './customers.validation.js';

const router = Router();
router.use(authenticate, resolveTenant);

router.get('/', requirePermission(PERMISSIONS.CUSTOMERS_READ), controller.list);
router.get('/:id', requirePermission(PERMISSIONS.CUSTOMERS_READ), controller.getById);
router.post('/', requirePermission(PERMISSIONS.CUSTOMERS_WRITE), validate(customerSchema), controller.create);
router.put('/:id', requirePermission(PERMISSIONS.CUSTOMERS_WRITE), validate(updateCustomerSchema), controller.update);
router.delete('/:id', requirePermission(PERMISSIONS.CUSTOMERS_DELETE), controller.remove);

export default router;
