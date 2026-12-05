import { Suspense } from 'react';
import { categorySchema } from '@/catalog/schema';
import { getCatalog } from '@/catalog/store-catalog';
import { Banner } from '@/components/banner';
import { ProductGrid } from '@/components/product-grid';
import { Recommendations } from '@/components/recommendations';
import { TrackPageView } from '@/components/track-page-view';
import { isNewBannerOn } from '@/lever';

// Evaluated on every request, on the server: no cached page of another user and no flash
// of the wrong banner (AC-8.5, store plan D6).
export const dynamic = 'force-dynamic';

/** The catalog has ~2,000 products (FR-001); the grid shows the first ones, as before. */
const HOME_GRID_LIMIT = 24;

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const parsed = categorySchema.safeParse((await searchParams).category);
  const category = parsed.success ? parsed.data : undefined;
  const [newBanner, catalog] = await Promise.all([isNewBannerOn(), getCatalog()]);

  return (
    <div className="flex flex-col gap-8">
      <TrackPageView path="/" />
      <Banner kind={newBanner ? 'new' : 'default'} />
      {/* The page never waits for the service: empty fallback (003/AC-6.6). */}
      <Suspense fallback={null}>
        <Recommendations slot="home" />
      </Suspense>
      <ProductGrid
        products={catalog.list(category).slice(0, HOME_GRID_LIMIT)}
        category={category}
      />
    </div>
  );
}
