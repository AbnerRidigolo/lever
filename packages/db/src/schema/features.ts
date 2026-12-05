import type { OnlineFeatures } from '@lever/schemas';
import { jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

import { id, timestamps } from './columns.js';
import { environments } from './projects.js';

/** Online user features, loaded in batch from the gold (003, AC-1.4, plan-base D7). */
export const userFeaturesOnline = pgTable(
  'user_features_online',
  {
    id: id(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    features: jsonb('features').$type<OnlineFeatures>().notNull(),
    featureSchemaVersion: text('feature_schema_version').notNull(),
    dataThrough: timestamp('data_through', { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (table) => [
    unique('user_features_online_environment_id_user_id_unique').on(
      table.environmentId,
      table.userId,
    ),
  ],
);

/** Online product features, keyed by the public `prd-NNNN` id (003, section 7.1). */
export const productFeaturesOnline = pgTable(
  'product_features_online',
  {
    id: id(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    /**
     * Public `prd-NNNN` key, deliberately without a foreign key (spec 003, section 7.1): this
     * table is per environment, while `products` is per project and keyed by uuid.
     */
    productId: text('product_id').notNull(),
    features: jsonb('features').$type<OnlineFeatures>().notNull(),
    featureSchemaVersion: text('feature_schema_version').notNull(),
    dataThrough: timestamp('data_through', { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (table) => [
    unique('product_features_online_environment_id_product_id_unique').on(
      table.environmentId,
      table.productId,
    ),
  ],
);
