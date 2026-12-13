import { z } from 'zod';
import { ALL_PERMISSIONS } from '../../utils/permissions.js';

export const createUserSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(160),
  phone: z.string().trim().max(24).optional().default(''),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  role: z.enum(['firm_admin', 'manager', 'staff', 'accountant', 'viewer']).default('staff'),
  permissions: z.array(z.string()).optional().default([]).refine(
    (arr) => arr.every((p) => ALL_PERMISSIONS.includes(p)),
    'Contains unrecognized permission'
  ),
});

export const updateUserSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().max(24).optional(),
  role: z.enum(['firm_admin', 'manager', 'staff', 'accountant', 'viewer']).optional(),
  status: z.enum(['active', 'inactive', 'locked']).optional(),
  permissions: z.array(z.string()).optional().refine(
    (arr) => !arr || arr.every((p) => ALL_PERMISSIONS.includes(p)),
    'Contains unrecognized permission'
  ),
  newPassword: z.string().min(8).max(128).optional(),
});
