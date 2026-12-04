import { closeSdkRuntime } from './sdk-adapter';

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
 */
export function registerShutdownHandler(
  source: SignalSource = process,
  options: { close?: () => Promise<void>; manual?: boolean } = {},
): void {
  const close = options.close ?? closeSdkRuntime;
  const manual = options.manual ?? Boolean(process.env.NEXT_MANUAL_SIG_HANDLE);
  source.once('SIGTERM', () => {
    void close().finally(() => {
      if (manual) source.exit(143);
    });
  });
}
