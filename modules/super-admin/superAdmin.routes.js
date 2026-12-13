import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { requireSuperAdmin } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import * as controller from './superAdmin.controller.js';
import {
  registerFirmSchema,
  updateFirmSchema,
  firmStatusSchema,
  subscriptionSchema,
  backupCreateSchema,
  backupRestoreSchema,
} from './superAdmin.validation.js';

const router = Router();

router.use(authenticate, requireSuperAdmin);

router.get('/dashboard', controller.getDashboard);
router.get('/firms', controller.listFirms);
router.post('/firms', validate(registerFirmSchema), controller.registerFirm);
router.get('/firms/:id', controller.getFirmDetails);
router.put('/firms/:id', validate(updateFirmSchema), controller.updateFirm);
router.patch('/firms/:id/status', validate(firmStatusSchema), controller.updateFirmStatus);
router.post('/firms/:id/subscription', validate(subscriptionSchema), controller.assignSubscription);
router.get('/plans', controller.listPlans);
router.get('/audit-logs', controller.listAuditLogs);
router.get('/backups', controller.listBackups);
router.post('/backups', validate(backupCreateSchema), controller.createBackup);
router.post('/backups/restore', validate(backupRestoreSchema), controller.restoreBackup);

export default router;
