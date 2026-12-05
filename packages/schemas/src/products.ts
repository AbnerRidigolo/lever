import { z } from 'zod';

/** Catalog categories of the demo store (003, plan-base D5). */
export const PRODUCT_CATEGORIES = ['casa', 'cozinha', 'escritorio', 'lazer'] as const;
export const productCategorySchema = z.enum(PRODUCT_CATEGORIES);
export type ProductCategory = z.infer<typeof productCategorySchema>;

export const PRODUCT_ID_PATTERN = /^prd-\d{4}$/;
export const productIdSchema = z.string().regex(PRODUCT_ID_PATTERN, 'must follow prd-NNNN');
export type ProductId = z.infer<typeof productIdSchema>;

export const PRODUCT_ILLUSTRATION_SHAPES = ['circle', 'square', 'triangle', 'diamond'] as const;

/** Illustration data the store renders for a product (`products.display`). */
export const productDisplaySchema = z.object({
  hue: z.int().min(0).max(359),
  shape: z.enum(PRODUCT_ILLUSTRATION_SHAPES),
});
export type ProductDisplay = z.infer<typeof productDisplaySchema>;

/** Product of a project's catalog, the single source for store, training and service (FR-001). */
export const productSchema = z.object({
  productId: productIdSchema,
  name: z.string().min(1).max(80),
  description: z.string().min(1).max(400),
  category: productCategorySchema,
  priceCents: z.int().positive(),
  active: z.boolean(),
  display: productDisplaySchema,
});
export type Product = z.infer<typeof productSchema>;
