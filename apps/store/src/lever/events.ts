import type { EventProperties } from '@lever/schemas';

import { getIdentity } from '@/server/context';
import { logger } from '@/server/logger';

import { getLever } from './index';

/**
 * Queues a business event for the identity of the current request: the same `user.id` the
 * evaluations use (AC-10.1). Fire and forget: it returns at once, never throws and is never
 * awaited, so it adds nothing to the response (AC-10.4). Failures are logged without the
 * properties.
 */
export function trackEvent(name: string, properties: EventProperties): void {
  void (async () => {
    try {
      const [lever, identity] = await Promise.all([getLever(), getIdentity()]);
      lever.track(name, identity.user, properties);
    } catch (error) {
      logger.error(
        { eventName: name, error: error instanceof Error ? error.message : String(error) },
        'event tracking failed',
      );
    }
  })();
}
