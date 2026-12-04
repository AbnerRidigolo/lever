import { logger as defaultLogger } from '@/server/logger';

import { closeSdkRuntime } from './sdk-adapter';

/** True when Next leaves SIGTERM to the store: `NEXT_MANUAL_SIG_HANDLE` is `1` or `true`. */
export function isManualSignalHandling(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const value = env.NEXT_MANUAL_SIG_HANDLE;
  return value === '1' || value === 'true';
}

/** True when the SDK adapter is in use and a collector receives its events. */
function sendsEvents(env: Record<string, string | undefined>): boolean {
  const collector = env.LEVER_COLLECTOR_URL;
  return env.LEVER_ADAPTER !== 'stub' && collector !== undefined && collector !== '';
}

/** The part of `process` the shutdown handler uses. */
export interface SignalSource {
  once(signal: 'SIGTERM', listener: () => void): unknown;
  exit(code: number): never;
}

/**
 * On SIGTERM, flushes the SDK event queue before the process stops, so the last events of a
 * deploy or a scale-down are not lost (store-002 D8). `next start` has its own SIGTERM handler
 * that exits as soon as the server is closed, which wins the race against the flush (checked:
 * the queued events were lost). With `NEXT_MANUAL_SIG_HANDLE=1`, which the `start` script sets,
 * Next leaves the signal to this handler, which exits after the flush (code 143, as Next does).
 * Without it (for instance `pnpm dev`) the flush does not run, so a warning is logged once at
 * startup when events are being sent.
 */
export function registerShutdownHandler(
  source: SignalSource = process,
  options: {
    close?: () => Promise<void>;
    manual?: boolean;
    /** Whether events are sent to a collector; defaults to the process environment. */
    sendsEvents?: boolean;
    logger?: Pick<typeof defaultLogger, 'warn'>;
  } = {},
): void {
  const close = options.close ?? closeSdkRuntime;
  const manual = options.manual ?? isManualSignalHandling();
  const sending = options.sendsEvents ?? sendsEvents(process.env);
  if (sending && !manual) {
    (options.logger ?? defaultLogger).warn(
      { env: 'NEXT_MANUAL_SIG_HANDLE' },
      'NEXT_MANUAL_SIG_HANDLE=1 is not set: events still queued at shutdown may be lost; start the store with it set (pnpm start does)',
    );
  }
  source.once('SIGTERM', () => {
    void close().finally(() => {
      if (manual) source.exit(143);
    });
  });
}
