import { z } from 'zod';

export const createPolicySchema = z.object({
  customerId: z.coerce.number().int().positive('Customer is required'),
  policyNumber: z.string().trim().min(3, 'Policy number is required').max(40),
  planNumber: z.string().trim().max(20).optional().default(''),
  planName: z.string().trim().min(2, 'Plan name is required').max(140),
  planType: z.string().trim().max(60).optional().default('Endowment'),
  sumAssuredPaise: z.coerce.number().int().positive('Sum assured must be greater than zero'),
  premiumAmountPaise: z.coerce.number().int().positive('Premium amount must be greater than zero'),
  gstPaise: z.coerce.number().int().min(0).optional().default(0),
  premiumMode: z.enum(['monthly', 'quarterly', 'half_yearly', 'yearly', 'single']).default('yearly'),
  commencementDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Commencement date must be YYYY-MM-DD'),
  riskDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')).optional().default(''),
  nextDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')).optional().default(''),
  policyTermYears: z.coerce.number().int().min(1).max(100).default(15),
  premiumPayingTermYears: z.coerce.number().int().min(1).max(100).default(15),
  maturityDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')).optional().default(''),
  nomineeName: z.string().trim().max(120).optional().default(''),
  nomineeRelation: z.string().trim().max(60).optional().default(''),
  branchCode: z.string().trim().max(40).optional().default(''),
  firstYearCommissionBps: z.coerce.number().int().min(0).max(10000).optional(),
  renewalCommissionBps: z.coerce.number().int().min(0).max(10000).optional(),
  status: z.enum(['draft', 'active']).optional().default('draft'),
  notes: z.string().trim().max(1000).optional().default(''),
});

export const updatePolicySchema = createPolicySchema.omit({ customerId: true, status: true }).partial();

export const policyStatusSchema = z.object({
  status: z.enum(['draft', 'active', 'lapsed', 'paid_up', 'matured', 'surrendered', 'claim_settled', 'cancelled']),
  reason: z.string().trim().max(300).optional().default(''),
});
