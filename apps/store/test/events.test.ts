import type { EventProperties } from '@lever/schemas';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LeverAdapter } from '@/lever/adapter';

import { USER } from './helpers';

const mocks = vi.hoisted(() => ({
  getIdentity: vi.fn(),
  getLever: vi.fn(),
  lines: [] as Record<string, unknown>[],
}));

vi.mock('@/server/context', () => ({ getIdentity: mocks.getIdentity }));
vi.mock('@/lever/index', () => ({ getLever: mocks.getLever }));
vi.mock('@/server/logger', async () => {
  const { pino } = await import('pino');
  return {
    logger: pino(
      { level: 'debug' },
      { write: (line: string) => mocks.lines.push(JSON.parse(line) as Record<string, unknown>) },
    ),
  };
});

const { trackEvent } = await import('@/lever/events');

function leverThat(track: LeverAdapter['track']): LeverAdapter {
  return {
    getFlag: (_key, _user, defaultValue) => Promise.resolve(defaultValue),
    getVariant: (_key, _user, fallback) => Promise.resolve(fallback),
    track,
    eventMetrics: () => null,
    configAgeSeconds: () => null,
    configVersion: () => null,
  };
}

beforeEach(() => {
  mocks.lines.length = 0;
  mocks.getIdentity.mockReset();
  mocks.getLever.mockReset();
});

describe('trackEvent (store-002)', () => {
  it('002/AC-10.1: tracks with the same user as getIdentity', async () => {
    const calls: { name: string; userId: string; properties?: EventProperties }[] = [];
    mocks.getIdentity.mockResolvedValue({ user: USER, source: 'anonymous' });
    mocks.getLever.mockResolvedValue(
      leverThat((name, user, properties) => {
        calls.push({ name, userId: user.id, ...(properties === undefined ? {} : { properties }) });
      }),
    );
    trackEvent('product_view', { productId: 'p-1' });
    await vi.waitFor(() => {
      expect(calls).toEqual([
        { name: 'product_view', userId: USER.id, properties: { productId: 'p-1' } },
      ]);
    });
  });

  it('002/AC-10.4: never throws when the identity throws', async () => {
    mocks.getIdentity.mockRejectedValue(new Error('no request context'));
    mocks.getLever.mockResolvedValue(leverThat(() => undefined));
    expect(() => {
      trackEvent('page_view', { path: '/' });
    }).not.toThrow();
    await vi.waitFor(() => {
      expect(mocks.lines[0]).toMatchObject({ eventName: 'page_view', errorName: 'Error' });
    });
    expect(JSON.stringify(mocks.lines)).not.toContain('no request context');
  });

  it('002/AC-10.4: never throws when the client throws', async () => {
    mocks.getIdentity.mockResolvedValue({ user: USER, source: 'anonymous' });
    mocks.getLever.mockResolvedValue(
      leverThat(() => {
        throw new Error('client exploded');
      }),
    );
    expect(() => {
      trackEvent('purchase', { orderId: 'LV-AAAAAAA2' });
    }).not.toThrow();
    await vi.waitFor(() => {
      expect(mocks.lines[0]).toMatchObject({ eventName: 'purchase' });
    });
    expect(JSON.stringify(mocks.lines)).not.toContain(USER.id);
  });

  it('is not awaited: returns before the identity resolves', () => {
    mocks.getIdentity.mockReturnValue(new Promise(() => undefined));
    mocks.getLever.mockReturnValue(new Promise(() => undefined));
    trackEvent('page_view', { path: '/' });
  });
});
