import type { RecoSlot } from '@lever/schemas';

import { getCatalog } from '@/catalog/store-catalog';
import { getLever } from '@/lever';
import { getIdentity } from '@/server/context';
import { storeDb } from '@/server/db';
import { storeEnv } from '@/server/env';
import { safeErrorInfo } from '@/server/error-info';
import { logger } from '@/server/logger';
import { storeMetrics } from '@/server/metrics';

import { createRecommendationClient } from './client';
import {
  createModelVersionResolver,
  findVariantModelVersion,
  resolveModelVersion,
  type VariantModelLookup,
} from './model-version';
import { createShowcaseLoader, type Showcase, type ShowcaseLoader } from './showcase';

// Process-wide wiring of the showcase: one loader (with its popularity cache) and one model
// version resolver per process, kept across hot reloads of `next dev`.

const GLOBAL_KEY = '__leverStoreShowcase';
interface ShowcaseRuntime {
  load: ShowcaseLoader;
  resolve: VariantModelLookup;
}
type GlobalWithShowcase = typeof globalThis & { [GLOBAL_KEY]?: ShowcaseRuntime };

function runtime(): ShowcaseRuntime {
  const scope = globalThis as GlobalWithShowcase;
  const existing = scope[GLOBAL_KEY];
  if (existing !== undefined) return existing;
  const env = storeEnv();
  const created: ShowcaseRuntime = {
    load: createShowcaseLoader({
      client:
        env.LEVER_RECOMMENDATION_URL === undefined
          ? undefined
          : createRecommendationClient({
              baseUrl: env.LEVER_RECOMMENDATION_URL,
              apiKey: env.LEVER_API_KEY,
              timeoutMs: env.RECOMMENDATION_TIMEOUT_MS,
            }),
      catalog: getCatalog,
      logger,
      metrics: storeMetrics(),
    }),
    resolve: createModelVersionResolver({
      lookup: (variantKey) =>
        findVariantModelVersion(storeDb(), env.STORE_PROJECT_SLUG, variantKey),
      logger,
    }),
  };
  scope[GLOBAL_KEY] = created;
  return created;
}

/**
 * Showcase of a slot for the current request (003/AC-6.2, AC-6.6). Never throws: anything
 * unexpected omits the showcase and is logged, so the page still renders.
 */
export async function loadShowcase(slot: RecoSlot, contextProductId?: string): Promise<Showcase> {
  try {
    const { load, resolve } = runtime();
    const [lever, identity] = await Promise.all([getLever(), getIdentity()]);
    const { modelVersion } = await resolveModelVersion({ lever, user: identity.user, resolve });
    return await load({
      userId: identity.user.id,
      slot,
      ...(modelVersion === undefined ? {} : { modelVersion }),
      ...(contextProductId === undefined ? {} : { contextProductId }),
    });
  } catch (error) {
    logger.error({ slot, ...safeErrorInfo(error) }, 'recommendations showcase failed');
    storeMetrics().showcaseOmitted(slot, 'error');
    return { kind: 'omitted', slot, reason: 'error' };
  }
}
