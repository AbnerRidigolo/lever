import { NextResponse, type NextRequest } from 'next/server';

import { getCatalog } from '@/catalog/store-catalog';
import { trackEvent } from '@/lever/events';
import { parseClick } from '@/reco/events';
import { safeErrorInfo } from '@/server/error-info';
import { logger } from '@/server/logger';

export const dynamic = 'force-dynamic';

/**
 * Click on a showcase card (003/AC-6.3, store-003 D5): validates the five fields, tracks
 * `reco_click` and redirects to the product. Works without client JavaScript. An invalid click
 * is not tracked and goes to the home page.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ recommendationId: string }> },
): Promise<NextResponse> {
  const home = new URL('/', request.url);
  const click = parseClick((await params).recommendationId, request.nextUrl.searchParams);
  if (click === undefined) {
    logger.warn('invalid showcase click ignored');
    return NextResponse.redirect(home, 303);
  }
  let slug: string | undefined;
  try {
    slug = (await getCatalog()).findById(click.productId)?.slug;
  } catch (error) {
    logger.error({ ...safeErrorInfo(error) }, 'catalog unavailable for a showcase click');
  }
  if (slug === undefined) {
    logger.warn({ productId: click.productId }, 'showcase click on an unknown product ignored');
    return NextResponse.redirect(home, 303);
  }
  trackEvent('reco_click', click);
  return NextResponse.redirect(new URL(`/products/${slug}`, request.url), 303);
}
