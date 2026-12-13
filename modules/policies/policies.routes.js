import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { resolveTenant } from '../../middleware/tenant.js';
import { requirePermission } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { PERMISSIONS } from '../../utils/permissions.js';
import * as controller from './policies.controller.js';
import { createPolicySchema, updatePolicySchema, policyStatusSchema } from './policies.validation.js';

const router = Router();
router.use(authenticate, resolveTenant);

router.get('/', requirePermission(PERMISSIONS.POLICIES_READ), controller.list);
router.get('/:id', requirePermission(PERMISSIONS.POLICIES_READ), controller.getById);
router.post('/', requirePermission(PERMISSIONS.POLICIES_WRITE), validate(createPolicySchema), controller.create);
router.put('/:id', requirePermission(PERMISSIONS.POLICIES_WRITE), validate(updatePolicySchema), controller.update);
router.post('/:id/activate', requirePermission(PERMISSIONS.POLICIES_ACTIVATE), controller.activate);
router.patch('/:id/status', requirePermission(PERMISSIONS.POLICIES_ACTIVATE), validate(policyStatusSchema), controller.updateStatus);

export default router;
