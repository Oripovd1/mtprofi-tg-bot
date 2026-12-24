import { z } from 'zod';

const UnitKindSchema = z.enum(['kg', 'pcs']).nullable().default(null);

export const ExtractedItemSchema = z.object({
  productQuery: z.string().trim().min(1),
  quantity: z.number().positive().nullable(),
  unit: UnitKindSchema,
  unitPrice: z.number().positive().nullable().default(null),
  priceUnit: UnitKindSchema,
  discountPct: z
    .number()
    .min(0)
    .max(100)
    .nullable()
    .optional()
    .transform((val) => (val === null ? undefined : val)),
});

export const ExtractedReleaseSchema = z.object({
  isWarehouseRelease: z.boolean(),
  clientQuery: z.string().trim().min(1).nullable(),
  salespersonQuery: z.string().trim().min(1).nullable(),
  saleDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  deliveryAddress: z.string().trim().min(1).nullable(),
  notes: z.string().trim().min(1).nullable(),
  paymentNote: z.string().trim().min(1).nullable().default(null),
  items: z.array(ExtractedItemSchema).max(200),
});

export type ExtractedItem = z.infer<typeof ExtractedItemSchema>;
export type ExtractedRelease = z.infer<typeof ExtractedReleaseSchema>;
