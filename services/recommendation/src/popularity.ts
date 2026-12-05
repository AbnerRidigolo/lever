import type { Database } from '@lever/db';

import type { RankedList } from './ranking.js';

export interface PopularityInput {
  environmentId: string;
  now: Date;
  /** Maximum number of items (1..20), the request's `limit`. */
  limit: number;
  db: Database;
}

export type PopularityFn = (input: PopularityInput) => Promise<RankedList>;

/**
 * Popularity list of an environment, the fallback of AC-5.3 and AC-5.4: formula and window.
 *
 * Reserved for the author (AGENTS.md, spec 003 section 8.1): do not implement here.
 */
export function computePopularity(_input: PopularityInput): Promise<RankedList> {
  throw new Error('not implemented: reserved for author');
}
