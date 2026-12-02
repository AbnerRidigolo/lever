import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { buildEventCases, EVENT_CASES_PATH, renderEventCases } from '../scripts/gen-event-cases.js';

describe('gen-event-cases', () => {
  it('002/D5: the committed data/contracts/event-cases.json matches what the Zod schema generates', async () => {
    const committed = await readFile(EVENT_CASES_PATH, 'utf8');
    expect(committed).toBe(renderEventCases());
  });

  it('002/D5: the cases cover both verdicts and both event types', () => {
    const cases = buildEventCases();
    expect(cases.some((c) => c.valid)).toBe(true);
    expect(cases.some((c) => !c.valid)).toBe(true);
    expect(cases.some((c) => c.valid && c.name.startsWith('exposure'))).toBe(true);
    expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
  });
});
