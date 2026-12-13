import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validate } from '../../middleware/validate.js';
import { authRateLimiter } from '../../middleware/rateLimiter.js';
import * as controller from './auth.controller.js';
import {
  setupSchema,
  superAdminLoginSchema,
  firmLoginSchema,
  changePasswordSchema,
} from './auth.validation.js';

const router = Router();

router.get('/setup-status', controller.getSetupStatus);
router.post('/setup', authRateLimiter, validate(setupSchema), controller.setupPlatform);
router.post('/super-admin/login', authRateLimiter, validate(superAdminLoginSchema), controller.superAdminLogin);
router.post('/firm/login', authRateLimiter, validate(firmLoginSchema), controller.firmLogin);

router.get('/me', authenticate, controller.getMe);
router.post('/change-password', authenticate, validate(changePasswordSchema), controller.changePassword);
router.post('/logout', authenticate, controller.logout);

export default router;
