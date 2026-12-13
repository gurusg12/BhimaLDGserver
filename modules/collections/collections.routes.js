import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { resolveTenant } from '../../middleware/tenant.js';
import { requirePermission } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { PERMISSIONS } from '../../utils/permissions.js';
import * as controller from './collections.controller.js';
import {
  createCollectionSchema,
  remitCollectionSchema,
  reverseCollectionSchema,
} from './collections.validation.js';

const router = Router();
router.use(authenticate, resolveTenant);

router.get('/', requirePermission(PERMISSIONS.COLLECTIONS_READ), controller.list);
router.get('/:id/receipt', requirePermission(PERMISSIONS.COLLECTIONS_READ), controller.getReceipt);
router.post('/', requirePermission(PERMISSIONS.COLLECTIONS_WRITE), validate(createCollectionSchema), controller.create);
router.patch('/:id/remit', requirePermission(PERMISSIONS.COLLECTIONS_REMIT), validate(remitCollectionSchema), controller.updateRemittance);
router.post('/:id/reverse', requirePermission(PERMISSIONS.COLLECTIONS_WRITE), validate(reverseCollectionSchema), controller.reverse);

export default router;
