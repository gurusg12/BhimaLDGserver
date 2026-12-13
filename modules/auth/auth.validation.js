import { z } from 'zod';

export const setupSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters').max(120),
  email: z.string().trim().email('Valid email address required').max(160),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  createSampleFirm: z.boolean().optional().default(false),
});

export const superAdminLoginSchema = z.object({
  email: z.string().trim().email('Valid email required'),
  password: z.string().min(1, 'Password is required'),
});

export const firmLoginSchema = z.object({
  firmCode: z.string().trim().min(2, 'Firm code is required').max(40),
  email: z.string().trim().email('Valid email required'),
  password: z.string().min(1, 'Password is required'),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
});
