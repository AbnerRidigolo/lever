import type { APIRequestContext } from '@playwright/test';

import { COLLECTOR_URL, TAP_URL } from './env';

/** An event as the collector received it (the SDK sends the fields below). */
export interface ReceivedEvent {
  type: 'track' | 'exposure';
  name?: string;
  userId: string;
  experimentKey?: string;
  variantKey?: string;
  properties?: Record<string, string | number | boolean>;
}

export async function receivedEvents(request: APIRequestContext): Promise<ReceivedEvent[]> {
  return (await (await request.get(`${TAP_URL}/__events`)).json()) as ReceivedEvent[];
}

/** `lever_collector_events_total{type=...,outcome="accepted"}`, summed over the reasons. */
export async function collectorAccepted(
  request: APIRequestContext,
  type: 'track' | 'exposure',
): Promise<number> {
  const text = await (await request.get(`${COLLECTOR_URL}/metrics`)).text();
  let total = 0;
  for (const line of text.split('\n')) {
    if (!line.startsWith('lever_collector_events_total{')) continue;
    if (!line.includes(`type="${type}"`) || !line.includes('outcome="accepted"')) continue;
    total += Number(line.slice(line.lastIndexOf(' ') + 1));
  }
  return total;
}
