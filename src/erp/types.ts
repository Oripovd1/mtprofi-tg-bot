import { z } from 'zod';

export const IdNameSchema = z.object({
  id: z.number().int(),
  name: z.string(),
});

export const UnitSchema = z.object({
  id: z.number().int(),
  code: z.string(),
  name: z.string(),
});

export const BotProductSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  sku: z.string().nullable(),
  manufacturer: IdNameSchema.nullable(),
  unit: UnitSchema.nullable(),
  packSize: z.string().nullable(),
  packPrice: z.string().nullable(),
  price: z.string().nullable(),
});

export const BotClientSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  companyName: z.string().nullable(),
  phone: z.string().nullable(),
  address: z.string().nullable(),
});

export const SalespersonSchema = z.object({
  id: z.number().int(),
  email: z.email(),
});

export const BotSaleProductSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  sku: z.string().nullable(),
  isActive: z.boolean(),
  manufacturer: IdNameSchema.nullable(),
  unit: UnitSchema.nullable(),
});

export const BotSaleLineResponseSchema = z.object({
  id: z.number().int(),
  productId: z.number().int(),
  quantity: z.string(),
  unitPrice: z.string(),
  packSize: z.string().nullable(),
  packPrice: z.string().nullable(),
  discountPct: z.string(),
  lineTotal: z.string(),
  product: BotSaleProductSchema,
});

export const BotSaleSchema = z.object({
  id: z.number().int(),
  number: z.string(),
  status: z.enum(['created', 'approved', 'canceled']),
  isPaid: z.boolean(),
  saleDate: z.string(),
  total: z.string(),
  client: z.object({
    id: z.number().int(),
    name: z.string(),
    companyName: z.string().nullable(),
  }),
  // For bot sales this is the ERP's service account, whose "email" is the label "Telegram bot".
  createdBy: z.object({ id: z.number().int(), email: z.string() }),
  salesperson: SalespersonSchema,
  createdAt: z.string(),
  paymentMethod: z.enum(['cash', 'bank_transfer', 'card']),
  deliveryAddress: z.string().nullable(),
  notes: z.string().nullable(),
  items: z.array(BotSaleLineResponseSchema),
});

export function paginatedSchema<T extends z.ZodType>(itemSchema: T) {
  return z.object({
    items: z.array(itemSchema),
    total: z.number().int().nonnegative(),
  });
}

export function dataEnvelopeSchema<T extends z.ZodType>(dataSchema: T) {
  return z.object({
    data: dataSchema,
  });
}

export const ErpErrorBodySchema = z.object({
  statusCode: z.number().int().optional(),
  message: z.union([z.string(), z.array(z.string())]).optional(),
  error: z.string().optional(),
  code: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export type BotProduct = z.infer<typeof BotProductSchema>;
export type BotClient = z.infer<typeof BotClientSchema>;
export type Salesperson = z.infer<typeof SalespersonSchema>;
export type BotSale = z.infer<typeof BotSaleSchema>;

export interface Paginated<T> {
  items: T[];
  total: number;
}

export interface CreateSaleLineInput {
  productId: number;
  quantity: string;
  discountPct?: string;
}

export interface CreateSaleRequest {
  releaseKey: string;
  clientId: number;
  salespersonId: number;
  saleDate: string;
  paymentMethod: 'cash' | 'bank_transfer' | 'card';
  deliveryAddress?: string | null;
  notes?: string;
  items: CreateSaleLineInput[];
}

export interface CreateSaleResult {
  sale: BotSale;
  created: boolean;
}
