import { randomUUID } from 'node:crypto';

import { productEmbeddings, products, projects } from '@lever/db';
import { EMBEDDING_DIMENSIONS, RECO_CANDIDATES_K } from '@lever/schemas';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { z } from 'zod';

import {
  candidateQuery,
  createPgvectorSearch,
  hnswSettings,
  type CandidateSearch,
} from '../src/candidates.js';
import { seededRandom } from './fixtures/build-models.js';
import { useTestDb } from './helpers.js';
import { clearModels, registerVersion } from './registry-helpers.js';

const db = useTestDb();
const explainSchema = z.object({
  'QUERY PLAN': z.tuple([z.object({ 'Execution Time': z.number() })]),
});
const CATALOG_SIZE = 10_000;
let search: CandidateSearch;
let projectId: string;
let wideVersion: string;
let narrowVersion: string;
const random = seededRandom(7);
/** Embedding of each product id in the wide version (10,000 products, NFR-003). */
const wide = new Map<string, Float32Array>();
const narrow = new Map<string, Float32Array>();
const productUuid = new Map<string, string>();

/** Clustered synthetic embeddings, closer to trained ones than uniform noise. */
const centers = Array.from({ length: 50 }, () =>
  Float32Array.from({ length: EMBEDDING_DIMENSIONS }, () => random() * 2 - 1),
);
function sampleEmbedding(): Float32Array {
  const center = centers[Math.floor(random() * centers.length)] ?? centers[0];
  return Float32Array.from(center ?? [], (value) => value + (random() - 0.5) * 0.6);
}

function cosineDistance(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return 1 - dot / Math.sqrt(na * nb);
}

function exactTop(embeddings: Map<string, Float32Array>, query: Float32Array, k: number): string[] {
  return [...embeddings.entries()]
    .map(([productId, embedding]) => ({ productId, distance: cosineDistance(query, embedding) }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, k)
    .map((row) => row.productId);
}

async function insertEmbeddings(versionId: string, embeddings: Map<string, Float32Array>) {
  const rows = [...embeddings.entries()].map(([productId, embedding]) => ({
    modelVersionId: versionId,
    productId: productUuid.get(productId) ?? '',
    embedding: Array.from(embedding),
  }));
  for (let start = 0; start < rows.length; start += 1_000) {
    await db.insert(productEmbeddings).values(rows.slice(start, start + 1_000));
  }
}

beforeAll(async () => {
  const [project] = await db
    .insert(projects)
    .values({ name: 'Reco bench', slug: `reco-bench-${randomUUID().slice(0, 8)}` })
    .returning({ id: projects.id });
  if (project === undefined) throw new Error('project not inserted');
  projectId = project.id;

  const catalog = Array.from({ length: CATALOG_SIZE }, (_, index) => ({
    projectId,
    productId: `prd-${String(index).padStart(4, '0')}`,
    name: `Product ${index}`,
    description: 'Synthetic product',
    category: 'books',
    priceCents: 1_000 + index,
    display: { hue: index % 360, shape: 'circle' as const },
  }));
  for (let start = 0; start < catalog.length; start += 1_000) {
    const inserted = await db
      .insert(products)
      .values(catalog.slice(start, start + 1_000))
      .returning({ id: products.id, productId: products.productId });
    for (const row of inserted) productUuid.set(row.productId, row.id);
  }

  wideVersion = (await registerVersion(db, { projectId, kind: 'two_tower' })).id;
  narrowVersion = (await registerVersion(db, { projectId, kind: 'two_tower' })).id;
  for (const productId of productUuid.keys()) wide.set(productId, sampleEmbedding());
  for (const productId of [...productUuid.keys()].slice(0, 150))
    narrow.set(productId, sampleEmbedding());
  await insertEmbeddings(wideVersion, wide);
  await insertEmbeddings(narrowVersion, narrow);
  await db.execute('ANALYZE product_embeddings');

  search = createPgvectorSearch(db, { efSearch: 100 });
}, 240_000);

afterAll(async () => {
  await clearModels(db);
  await db.delete(projects).where(eq(projects.id, projectId));
});

describe('pgvector candidate search', () => {
  it('003/AC-4.2: each two_tower version queries only its own embeddings', async () => {
    const query = sampleEmbedding();
    const fromNarrow = await search(narrowVersion, query, RECO_CANDIDATES_K);
    expect(fromNarrow).toHaveLength(narrow.size);
    for (const candidate of fromNarrow) {
      const embedding = narrow.get(candidate.productId);
      expect(embedding).toBeDefined();
      expect(candidate.distance).toBeCloseTo(cosineDistance(query, embedding ?? query), 4);
    }
    const fromWide = await search(wideVersion, query, 10);
    for (const candidate of fromWide) {
      expect(candidate.distance).toBeCloseTo(
        cosineDistance(query, wide.get(candidate.productId) ?? query),
        4,
      );
    }
  });

  it('003/AC-4.3: the search returns up to 200 candidates', async () => {
    const result = await search(wideVersion, sampleEmbedding(), RECO_CANDIDATES_K);
    expect(result).toHaveLength(RECO_CANDIDATES_K);
    const distances = result.map((row) => row.distance);
    expect(distances).toEqual([...distances].sort((a, b) => a - b));
  });

  it('003/AC-4.3: inactive products are not candidates', async () => {
    const query = sampleEmbedding();
    const [nearest] = await search(narrowVersion, query, 1);
    const uuid = productUuid.get(nearest?.productId ?? '') ?? '';
    await db
      .update(products)
      .set({ active: false })
      .where(inArray(products.id, [uuid]));
    try {
      const result = await search(narrowVersion, query, RECO_CANDIDATES_K);
      expect(result.map((row) => row.productId)).not.toContain(nearest?.productId);
    } finally {
      await db
        .update(products)
        .set({ active: true })
        .where(inArray(products.id, [uuid]));
    }
  });

  it('003/AC-4.3: HNSW recall against exact search is above 0.95 with 10,000 products (NFR-003)', async () => {
    let found = 0;
    const queries = 30;
    for (let index = 0; index < queries; index += 1) {
      const query = sampleEmbedding();
      const expected = new Set(exactTop(wide, query, RECO_CANDIDATES_K));
      const result = await search(wideVersion, query, RECO_CANDIDATES_K);
      found += result.filter((row) => expected.has(row.productId)).length;
    }
    const recall = found / (queries * RECO_CANDIDATES_K);
    // Logged for the measurements table of the README (NFR-003).
    console.info(
      `HNSW recall@${String(RECO_CANDIDATES_K)}: ${recall.toFixed(4)} (${String(queries)} queries)`,
    );
    expect(recall).toBeGreaterThan(0.95);
  });

  it('NFR-003: p99 of the HNSW query is under 10 ms with 10,000 products', async () => {
    // Timed inside Postgres (EXPLAIN ANALYZE of the service's own query), so the network of the
    // test machine does not count; the full round trip is logged for reference.
    const executionMs: number[] = [];
    const roundTripMs: number[] = [];
    for (let index = 0; index < 220; index += 1) {
      const query = sampleEmbedding();
      const [plan] = await db.transaction(async (tx) => {
        await tx.execute(hnswSettings(100));
        const explained = candidateQuery(tx, wideVersion, query, RECO_CANDIDATES_K).getSQL();
        return tx.execute(sql`EXPLAIN (ANALYZE, FORMAT JSON) ${explained}`);
      });
      const started = performance.now();
      await search(wideVersion, query, RECO_CANDIDATES_K);
      // The first 20 runs warm the caches.
      if (index < 20) continue;
      roundTripMs.push(performance.now() - started);
      executionMs.push(explainSchema.parse(plan)['QUERY PLAN'][0]['Execution Time']);
    }
    const p99 = (values: number[]) =>
      [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.99) - 1] ?? Infinity;
    console.info(
      `HNSW p99: ${p99(executionMs).toFixed(2)} ms in Postgres, ${p99(roundTripMs).toFixed(2)} ms round trip`,
    );
    expect(p99(executionMs)).toBeLessThan(10);
  });
});
