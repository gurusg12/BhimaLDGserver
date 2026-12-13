import { z } from 'zod';

export const customerSchema = z.object({
  customerCode: z.string().trim().max(32).optional(),
  fullName: z.string().trim().min(2, 'Customer full name is required').max(140),
  fatherOrSpouseName: z.string().trim().max(140).optional().default(''),
  dob: z.string().trim().max(20).optional().default(''),
  gender: z.enum(['', 'male', 'female', 'other']).optional().default(''),
  phone: z.string().trim().min(7, 'Valid phone number is required').max(24),
  altPhone: z.string().trim().max(24).optional().default(''),
  email: z.string().trim().email().or(z.literal('')).optional().default(''),
  address: z.string().trim().max(300).optional().default(''),
  city: z.string().trim().max(80).optional().default(''),
  state: z.string().trim().max(80).optional().default(''),
  pincode: z.string().trim().max(16).optional().default(''),
  panNumber: z.string().trim().max(20).optional().default(''),
  aadhaarLast4: z.string().trim().max(4).optional().default(''),
  occupation: z.string().trim().max(100).optional().default(''),
  annualIncomePaise: z.coerce.number().int().min(0).optional().default(0),
  kycStatus: z.enum(['pending', 'verified', 'rejected']).optional().default('pending'),
  status: z.enum(['active', 'inactive']).optional().default('active'),
  notes: z.string().trim().max(1000).optional().default(''),
});

export const updateCustomerSchema = customerSchema.partial();
