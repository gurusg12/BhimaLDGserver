import { z } from 'zod';

export const registerFirmSchema = z.object({
  firmCode: z.string().trim().min(2).max(24).regex(/^[A-Za-z0-9_-]+$/, 'Firm code must be alphanumeric'),
  firmName: z.string().trim().min(2).max(160),
  agentName: z.string().trim().min(2).max(120),
  agencyCode: z.string().trim().max(60).optional().default(''),
  branchCode: z.string().trim().max(40).optional().default(''),
  divisionName: z.string().trim().max(120).optional().default(''),
  email: z.string().trim().email().max(160),
  phone: z.string().trim().max(24).optional().default(''),
  address: z.string().trim().max(300).optional().default(''),
  city: z.string().trim().max(80).optional().default(''),
  state: z.string().trim().max(80).optional().default(''),
  pincode: z.string().trim().max(16).optional().default(''),
  panNumber: z.string().trim().max(20).optional().default(''),
  gstNumber: z.string().trim().max(24).optional().default(''),
  adminName: z.string().trim().min(2).max(120),
  adminEmail: z.string().trim().email().max(160),
  adminPassword: z.string().min(8, 'Admin password must be at least 8 characters').max(128),
  planId: z.coerce.number().int().positive().optional().default(1),
  subscriptionMonths: z.coerce.number().int().min(1).max(60).optional().default(12),
});

export const updateFirmSchema = z.object({
  firmName: z.string().trim().min(2).max(160).optional(),
  agentName: z.string().trim().min(2).max(120).optional(),
  agencyCode: z.string().trim().max(60).optional(),
  branchCode: z.string().trim().max(40).optional(),
  divisionName: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(24).optional(),
  address: z.string().trim().max(300).optional(),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(80).optional(),
  pincode: z.string().trim().max(16).optional(),
  panNumber: z.string().trim().max(20).optional(),
  gstNumber: z.string().trim().max(24).optional(),
});

export const firmStatusSchema = z.object({
  status: z.enum(['active', 'inactive', 'suspended', 'pending']),
  reason: z.string().trim().max(300).optional().default(''),
});

export const subscriptionSchema = z.object({
  planId: z.coerce.number().int().positive(),
  status: z.enum(['trial', 'active', 'past_due', 'expired', 'cancelled']).default('active'),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amountPaise: z.coerce.number().int().min(0).optional(),
  autoRenew: z.boolean().optional().default(true),
  notes: z.string().trim().max(400).optional().default(''),
});

export const backupCreateSchema = z.object({
  scope: z.enum(['master', 'firm']).default('master'),
  firmId: z.coerce.number().int().positive().optional(),
});

export const backupRestoreSchema = z.object({
  scope: z.enum(['master', 'firm']),
  firmId: z.coerce.number().int().positive().optional(),
  filename: z.string().trim().min(5).max(120),
});
