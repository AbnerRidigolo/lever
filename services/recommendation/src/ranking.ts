import type { OnlineFeatures, ProductId } from '@lever/schemas';

/** One product of the ranked list; the service adds the position (1..n). */
export interface RankedItem {
  productId: ProductId;
  score: number;
}
export type RankedList = RankedItem[];

/** A pgvector candidate with its online features (empty when the product has none). */
export interface RankCandidate {
  productId: ProductId;
  /** Cosine distance to the user embedding (smaller is closer). */
  distance: number;
  features: OnlineFeatures;
}

/** Everything the ranking needs; the service only gathers it (spec 003, section 8.1, plan D1). */
export interface RankInput {
  userFeatures: OnlineFeatures;
  /** The K = 200 nearest products, closest first. */
  candidates: readonly RankCandidate[];
  /** Products the user bought in the last `PURCHASE_EXCLUSION_DAYS` days (AC-5.2). */
  purchasedProductIds: ReadonlySet<string>;
  /** Maximum number of items to return (1..20). */
  limit: number;
  /** Runs the ONNX ranker: one row per candidate, in the manifest's feature order. */
  scoreBatch: (rows: Float32Array[]) => Promise<Float32Array>;
}

export type RankFn = (input: RankInput) => Promise<RankedList>;

/**
 * Builds the candidate feature vectors, applies the business rules (section 8.3) and cuts the list.
 *
 * Reserved for the author (AGENTS.md, spec 003 section 8.1): do not implement here.
 */
export function rankCandidates(_input: RankInput): Promise<RankedList> {
  throw new Error('not implemented: reserved for author');
}
