import { storeDb } from '@/server/db';
import { storeEnv } from '@/server/env';
import { logger } from '@/server/logger';

import { loadCatalog, type Catalog } from './catalog';

const GLOBAL_KEY = '__leverStoreCatalog';
type GlobalWithCatalog = typeof globalThis & { [GLOBAL_KEY]?: Promise<Catalog> | undefined };

/**
 * Catalog of the store's project, loaded once per process: it only changes with the seed
 * (store-003). A failed load is not cached, so the next request tries again.
 */
export function getCatalog(): Promise<Catalog> {
  const scope = globalThis as GlobalWithCatalog;
  const existing = scope[GLOBAL_KEY];
  if (existing !== undefined) return existing;
  const loading = (async () => loadCatalog(storeDb(), storeEnv().STORE_PROJECT_SLUG, logger))();
  scope[GLOBAL_KEY] = loading;
  loading.catch(() => {
    if (scope[GLOBAL_KEY] === loading) scope[GLOBAL_KEY] = undefined;
  });
  return loading;
}
