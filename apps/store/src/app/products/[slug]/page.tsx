import { Suspense } from 'react';
import { notFound } from 'next/navigation';

import { CATEGORY_LABELS } from '@/catalog/schema';
import { getCatalog } from '@/catalog/store-catalog';
import { AddToCartButton } from '@/components/add-to-cart-button';
import { ProductIllustration } from '@/components/product-illustration';
import { Recommendations } from '@/components/recommendations';
import { TrackPageView } from '@/components/track-page-view';
import { PageTitle } from '@/components/ui';
import { formatPrice } from '@/lib/format';
import { trackEvent } from '@/lever/events';

export const dynamic = 'force-dynamic';

export default async function ProductPage({ params }: { params: Promise<{ slug: string }> }) {
  const [{ slug }, catalog] = await Promise.all([params, getCatalog()]);
  const product = catalog.findBySlug(slug);
  if (product === undefined) notFound();
  trackEvent('product_view', { productId: product.id });

  return (
    <div className="flex flex-col gap-10">
      <article className="grid gap-8 md:grid-cols-2">
        <TrackPageView path={`/products/${product.slug}`} />
        <ProductIllustration product={product} className="max-w-md" />
        <div className="flex flex-col gap-3">
          <span className="text-sm text-neutral-500">{CATEGORY_LABELS[product.category]}</span>
          <PageTitle>{product.name}</PageTitle>
          <p className="text-neutral-700 dark:text-neutral-300">{product.description}</p>
          <p className="text-2xl font-semibold" data-testid="product-price">
            {formatPrice(product.priceCents)}
          </p>
          <AddToCartButton productId={product.id} />
        </div>
      </article>
      <Suspense fallback={null}>
        <Recommendations slot="product_page" contextProductId={product.id} />
      </Suspense>
    </div>
  );
}
