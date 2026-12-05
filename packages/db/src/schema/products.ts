import type { ProductDisplay } from '@lever/schemas';
import { boolean, index, integer, jsonb, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';

import { id, timestamps } from './columns.js';
import { projects } from './projects.js';

/** Product catalog of a project, the single source for store, training and service (003, FR-001). */
export const products = pgTable(
  'products',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** Public id `prd-NNNN`, validated by `productIdSchema`. */
    productId: text('product_id').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    /** One of `PRODUCT_CATEGORIES`, validated by Zod (plan-base D5). */
    category: text('category').notNull(),
    priceCents: integer('price_cents').notNull(),
    active: boolean('active').notNull().default(true),
    display: jsonb('display').$type<ProductDisplay>().notNull(),
    ...timestamps(),
  },
  (table) => [
    unique('products_project_id_product_id_unique').on(table.projectId, table.productId),
    index('products_project_id_category_idx').on(table.projectId, table.category),
  ],
);
