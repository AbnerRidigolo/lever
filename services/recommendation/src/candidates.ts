import { productEmbeddings, products, type Database } from '@lever/db';
import type { ProductId } from '@lever/schemas';
import { and, eq, sql, type SQL } from 'drizzle-orm';

/** A product near the user embedding. */
export interface Candidate {
  productId: ProductId;
  /** Cosine distance (0 = same direction). */
  distance: number;
}

/** Nearest products of one two-tower version (AC-4.2), closest first, at most `k`. */
export type CandidateSearch = (
  twoTowerVersionId: string,
  embedding: Float32Array,
  k: number,
) => Promise<Candidate[]>;

export interface PgvectorSearchOptions {
  /** `hnsw.ef_search` (plan D6). */
  efSearch: number;
}

/**
 * HNSW search in `product_embeddings` filtered by model version. `ef_search` and an iterative
 * scan (pgvector 0.8) are set per transaction: the index alone stops at `ef_search` rows, before
 * the version filter, so without the iterative scan a version could get fewer than K candidates.
 */
export function createPgvectorSearch(
  db: Database,
  options: PgvectorSearchOptions,
): CandidateSearch {
  return (twoTowerVersionId, embedding, k) =>
    db.transaction(async (tx) => {
      // Issued together so postgres.js pipelines them on the transaction's connection: the
      // settings still apply first, without waiting a round trip for them.
      const [, rows] = await Promise.all([
        tx.execute(hnswSettings(options.efSearch)),
        candidateQuery(tx, twoTowerVersionId, embedding, k),
      ]);
      return rows;
    });
}

/** Transaction-local HNSW settings (plan D6). */
export function hnswSettings(efSearch: number): SQL {
  return sql`select set_config('hnsw.ef_search', ${String(efSearch)}, true), set_config('hnsw.iterative_scan', 'strict_order', true)`;
}

/** The candidate query itself; exported so the NFR-003 test can time it inside Postgres. */
export function candidateQuery(
  db: Pick<Database, 'select'>,
  twoTowerVersionId: string,
  embedding: Float32Array,
  k: number,
) {
  // One bound parameter, referenced by its alias in ORDER BY, so it is sent and cast once.
  const distance =
    sql<number>`${productEmbeddings.embedding} <=> ${toVectorLiteral(embedding)}::vector`
      .mapWith(Number)
      .as('distance');
  return db
    .select({ productId: products.productId, distance })
    .from(productEmbeddings)
    .innerJoin(products, eq(products.id, productEmbeddings.productId))
    .where(and(eq(productEmbeddings.modelVersionId, twoTowerVersionId), eq(products.active, true)))
    .orderBy(sql`distance`)
    .limit(k);
}

/** pgvector text form, `[x,y,...]`. */
function toVectorLiteral(embedding: Float32Array): string {
  return `[${Array.from(embedding).join(',')}]`;
}
