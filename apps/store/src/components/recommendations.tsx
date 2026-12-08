import type { RecoSlot } from '@lever/schemas';

import { trackEvent } from '@/lever/events';
import { clickHref, impressionProperties } from '@/reco/events';
import { loadShowcase } from '@/reco/store-showcase';

import { TrackedProductCard } from './product-card';

/**
 * "Recomendados para você" (003/AC-6.3). A Server Component meant to sit inside `<Suspense>`
 * with an empty fallback, so the page never waits for the service (AC-6.6). The impressions
 * leave on the server when the showcase renders, one per product shown (store-003 D5).
 */
export async function Recommendations({
  slot,
  contextProductId,
}: {
  slot: RecoSlot;
  contextProductId?: string;
}) {
  const showcase = await loadShowcase(slot, contextProductId);
  if (showcase.kind === 'omitted') return null;

  for (const properties of impressionProperties(showcase)) {
    trackEvent('reco_impression', properties);
  }

  return (
    <section
      aria-labelledby={`reco-${slot}`}
      data-testid="recommendations"
      data-slot={slot}
      className="flex flex-col gap-4"
    >
      <h2 id={`reco-${slot}`} className="text-xl font-semibold">
        Recomendados para você
      </h2>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {showcase.items.map((item) => (
          <TrackedProductCard
            key={item.product.id}
            product={item.product}
            href={clickHref(showcase, item)}
          />
        ))}
      </div>
    </section>
  );
}
