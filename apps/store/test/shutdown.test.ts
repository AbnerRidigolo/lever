import { describe, expect, it, vi } from 'vitest';

import {
  isManualSignalHandling,
  registerShutdownHandler,
  type SignalSource,
} from '@/lever/shutdown';

function fakeProcess() {
  const listeners: (() => void)[] = [];
  const exits: number[] = [];
  const source: SignalSource = {
    once: (_signal, listener) => listeners.push(listener),
    exit: (code) => {
      exits.push(code);
      return undefined as never;
    },
  };
  return { source, listeners, exits };
}

describe('shutdown handler (store-002 D8)', () => {
  it('store-002 D8: SIGTERM closes the SDK client so the queue is flushed', () => {
    const { source, listeners } = fakeProcess();
    const close = vi.fn(() => Promise.resolve());
    registerShutdownHandler(source, { close, manual: false });

    expect(listeners).toHaveLength(1);
    expect(close).not.toHaveBeenCalled();
    listeners[0]?.();
    expect(close).toHaveBeenCalledOnce();
  });

  it('exits after the flush only when Next leaves the signal to this handler', async () => {
    const next = fakeProcess();
    registerShutdownHandler(next.source, { close: () => Promise.resolve(), manual: false });
    next.listeners[0]?.();
    await Promise.resolve();
    expect(next.exits).toEqual([]);

    const manual = fakeProcess();
    registerShutdownHandler(manual.source, { close: () => Promise.resolve(), manual: true });
    manual.listeners[0]?.();
    await vi.waitFor(() => {
      expect(manual.exits).toEqual([143]);
    });
  });

  it('store-002 D8: warns once at startup when events are sent and Next keeps SIGTERM', () => {
    const warn = vi.fn();
    registerShutdownHandler(fakeProcess().source, {
      close: () => Promise.resolve(),
      manual: false,
      sendsEvents: true,
      logger: { warn },
    });
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[1])).toContain(
      'events still queued at shutdown may be lost',
    );
  });

  it('store-002 D8: does not warn in manual mode or when no events are sent', () => {
    const warn = vi.fn();
    const close = () => Promise.resolve();
    registerShutdownHandler(fakeProcess().source, {
      close,
      manual: true,
      sendsEvents: true,
      logger: { warn },
    });
    registerShutdownHandler(fakeProcess().source, {
      close,
      manual: false,
      sendsEvents: false,
      logger: { warn },
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('store-002 D8: only "1" and "true" mean manual signal handling', () => {
    expect(isManualSignalHandling({ NEXT_MANUAL_SIG_HANDLE: '1' })).toBe(true);
    expect(isManualSignalHandling({ NEXT_MANUAL_SIG_HANDLE: 'true' })).toBe(true);
    expect(isManualSignalHandling({ NEXT_MANUAL_SIG_HANDLE: '0' })).toBe(false);
    expect(isManualSignalHandling({ NEXT_MANUAL_SIG_HANDLE: 'false' })).toBe(false);
    expect(isManualSignalHandling({ NEXT_MANUAL_SIG_HANDLE: '' })).toBe(false);
    expect(isManualSignalHandling({})).toBe(false);
  });
});
