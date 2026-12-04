import { trackEvent } from '@/lever/events';

/** Route without the query string or fragment: the query can carry what the user typed. */
export function pagePath(path: string): string {
  const end = path.search(/[?#]/);
  return end === -1 ? path : path.slice(0, end);
}

/**
 * Server component that queues `page_view` for the page it is rendered in (store-002 D1). It
 * renders nothing, runs on the server (no SDK in the browser) and, unlike the proxy, already
 * has the identity resolved and does not count prefetches.
 */
export function TrackPageView({ path }: { path: string }) {
  trackEvent('page_view', { path: pagePath(path) });
  return null;
}
