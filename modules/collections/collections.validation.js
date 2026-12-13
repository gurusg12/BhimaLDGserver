import { z } from 'zod';

export const createCollectionSchema = z.object({
  policyId: z.coerce.number().int().positive('Policy is required'),
  receiptNumber: z.string().trim().max(48).optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  collectionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Collection date must be YYYY-MM-DD'),
  premiumPaise: z.coerce.number().int().positive('Premium amount must be positive'),
  lateFeePaise: z.coerce.number().int().min(0).optional().default(0),
  gstPaise: z.coerce.number().int().min(0).optional().default(0),
  paymentMode: z.enum(['cash', 'upi', 'neft', 'cheque', 'card', 'nach', 'online']).default('upi'),
  paymentReference: z.string().trim().max(100).optional().default(''),
  isFirstYear: z.boolean().optional().default(false),
  notes: z.string().trim().max(500).optional().default(''),
});

export const remitCollectionSchema = z.object({
  remittanceStatus: z.enum(['pending', 'remitted', 'verified']),
  remittedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')).optional().default(''),
  remittanceReference: z.string().trim().max(100).optional().default(''),
});

export const reverseCollectionSchema = z.object({
  reason: z.string().trim().min(3, 'Reversal reason is required').max(300),
});
