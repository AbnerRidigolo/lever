import { EMBEDDING_DIMENSIONS, type OfflineMetrics } from '@lever/schemas';
import { sql } from 'drizzle-orm';
import {
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

import { id, timestamps } from './columns.js';
import { modelKindEnum, modelStatusEnum } from './enums.js';
import { experiments } from './experiments.js';
import { products } from './products.js';
import { environments, projects } from './projects.js';

/** Model registry: immutable artifact metadata per version (003, section 7.1, AC-3.1). */
export const modelVersions = pgTable(
  'model_versions',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: modelKindEnum('kind').notNull(),
    version: text('version').notNull(),
    artifactUri: text('artifact_uri').notNull(),
    artifactSha256: text('artifact_sha256').notNull(),
    featureSchemaVersion: text('feature_schema_version').notNull(),
    offlineMetrics: jsonb('offline_metrics').$type<OfflineMetrics>().notNull(),
    dataThrough: timestamp('data_through', { withTimezone: true }).notNull(),
    trainedAt: timestamp('trained_at', { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (table) => [
    unique('model_versions_project_id_kind_version_unique').on(
      table.projectId,
      table.kind,
      table.version,
    ),
    // Target of the composite FK that keeps `model_deployments.kind` in sync (plan-base D3).
    unique('model_versions_id_kind_unique').on(table.id, table.kind),
  ],
);

/** Status of a model version per environment (AC-3.2). */
export const modelDeployments = pgTable(
  'model_deployments',
  {
    id: id(),
    modelVersionId: uuid('model_version_id').notNull(),
    /** Denormalized from `model_versions` so the partial unique index can see it (plan-base D3). */
    kind: modelKindEnum('kind').notNull(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    status: modelStatusEnum('status').notNull(),
    ...timestamps(),
  },
  (table) => [
    foreignKey({
      name: 'model_deployments_model_version_kind_fk',
      columns: [table.modelVersionId, table.kind],
      foreignColumns: [modelVersions.id, modelVersions.kind],
    }).onDelete('cascade'),
    unique('model_deployments_model_version_id_environment_id_unique').on(
      table.modelVersionId,
      table.environmentId,
    ),
    uniqueIndex('model_deployments_one_production_idx')
      .on(table.environmentId, table.kind)
      .where(sql`${table.status} = 'production'`),
  ],
);

/** Experiment variant → model versions; frozen while the experiment is `running` (FR-007). */
export const experimentVariantModels = pgTable(
  'experiment_variant_models',
  {
    id: id(),
    experimentId: uuid('experiment_id')
      .notNull()
      .references(() => experiments.id, { onDelete: 'cascade' }),
    variantKey: text('variant_key').notNull(),
    twoTowerVersionId: uuid('two_tower_version_id')
      .notNull()
      .references(() => modelVersions.id, { onDelete: 'restrict' }),
    rankerVersionId: uuid('ranker_version_id')
      .notNull()
      .references(() => modelVersions.id, { onDelete: 'restrict' }),
    ...timestamps(),
  },
  (table) => [
    unique('experiment_variant_models_experiment_id_variant_key_unique').on(
      table.experimentId,
      table.variantKey,
    ),
    index('experiment_variant_models_two_tower_version_id_idx').on(table.twoTowerVersionId),
    index('experiment_variant_models_ranker_version_id_idx').on(table.rankerVersionId),
  ],
);

/** Product embeddings of a two-tower version, `vector(64)` with an HNSW cosine index (FR-005). */
export const productEmbeddings = pgTable(
  'product_embeddings',
  {
    id: id(),
    modelVersionId: uuid('model_version_id')
      .notNull()
      .references(() => modelVersions.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    ...timestamps(),
  },
  (table) => [
    unique('product_embeddings_model_version_id_product_id_unique').on(
      table.modelVersionId,
      table.productId,
    ),
    index('product_embeddings_product_id_idx').on(table.productId),
    index('product_embeddings_hnsw_idx').using('hnsw', table.embedding.op('vector_cosine_ops')),
  ],
);
