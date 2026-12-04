import { describe, expect, it, vi } from 'vitest';

import { registerShutdownHandler, type SignalSource } from '@/lever/shutdown';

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
  it('002/AC-10.3: SIGTERM closes the SDK client so the queue is flushed', () => {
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
});
