/**
 * Generates `data/contracts/event-cases.json`: collector events with the verdict of
 * `collectorEventSchema` (Zod). The Spark silver validation must give the same verdict on every
 * case (D5, `data/spark/tests/test_validation.py`); a Vitest test fails if the committed file
 * differs from what this script generates.
 *
 * Run (Node 22+ strips the types): node services/pipeline/scripts/gen-event-cases.ts
 *
 * Each case carries the event as JSON text (`eventJson`), so cases can hold what a JS object
 * cannot (numbers that overflow to Infinity, duplicate keys).
 */
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { collectorEventSchema } from '@lever/schemas';

export const EVENT_CASES_PATH = fileURLToPath(
  new URL('../../../data/contracts/event-cases.json', import.meta.url),
);

interface RawCase {
  name: string;
  eventJson: string;
}

export interface EventCase extends RawCase {
  valid: boolean;
}

const EVENT_ID = '5b0c4a2e-8f1d-4c3b-9a7e-2d6f1e0b9c11';
const sdk = { name: '@lever/sdk', version: '0.2.0' };

const track: Record<string, unknown> = {
  type: 'track',
  eventId: EVENT_ID,
  name: 'purchase',
  userId: 'user-1',
  timestamp: '2026-11-27T12:00:00.123Z',
  properties: { total: 129.9, currency: 'BRL', firstPurchase: true },
  sdk,
};

const exposure: Record<string, unknown> = {
  type: 'exposure',
  eventId: EVENT_ID,
  experimentKey: 'checkout-button',
  variantKey: 'treatment',
  userId: 'user-1',
  configVersion: 3,
  timestamp: '2026-11-27T12:00:00Z',
  sdk,
};

const json = (value: unknown): string => JSON.stringify(value);
const withTrack = (patch: Record<string, unknown>): string => json({ ...track, ...patch });
const withExposure = (patch: Record<string, unknown>): string => json({ ...exposure, ...patch });
const without = (base: Record<string, unknown>, key: string): string =>
  json(Object.fromEntries(Object.entries(base).filter(([k]) => k !== key)));
const manyProperties = (n: number): Record<string, number> =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${String(i)}`, i]));

const RAW_CASES: readonly RawCase[] = [
  // Valid baselines and accepted variations.
  { name: 'track: valid', eventJson: json(track) },
  {
    name: 'track: list of strings property (003/Q10)',
    eventJson: withTrack({ properties: { productIds: ['prd-0001', 'prd-0002'] } }),
  },
  // The general schema allows empty lists on purpose; purchasePropertiesSchema requires >= 1.
  { name: 'track: empty list property', eventJson: withTrack({ properties: { productIds: [] } }) },
  {
    name: 'track: list of 100 strings of 64 chars',
    eventJson: withTrack({
      properties: { productIds: Array.from({ length: 100 }, () => 'x'.repeat(64)) },
    }),
  },
  { name: 'exposure: valid', eventJson: json(exposure) },
  { name: 'track: properties omitted', eventJson: without(track, 'properties') },
  { name: 'track: empty properties', eventJson: withTrack({ properties: {} }) },
  { name: 'track: unknown keys are allowed', eventJson: withTrack({ extra: { nested: [1] } }) },
  {
    name: 'track: offset timestamp',
    eventJson: withTrack({ timestamp: '2026-11-27T09:00:00-03:00' }),
  },
  {
    name: 'track: offset -23:59',
    eventJson: withTrack({ timestamp: '2026-11-27T09:00:00-23:59' }),
  },
  {
    name: 'track: nanosecond timestamp',
    eventJson: withTrack({ timestamp: '2026-11-27T12:00:00.123456789Z' }),
  },
  { name: 'track: leap day', eventJson: withTrack({ timestamp: '2028-02-29T00:00:00Z' }) },
  { name: 'track: uppercase uuid', eventJson: withTrack({ eventId: EVENT_ID.toUpperCase() }) },
  {
    name: 'track: nil uuid',
    eventJson: withTrack({ eventId: '00000000-0000-0000-0000-000000000000' }),
  },
  { name: 'track: name of 64 chars', eventJson: withTrack({ name: `a${'b'.repeat(63)}` }) },
  { name: 'track: userId of 256 chars', eventJson: withTrack({ userId: 'u'.repeat(256) }) },
  {
    name: 'track: userId of 256 emoji (lengths count code points)',
    eventJson: withTrack({ userId: '\u{1F600}'.repeat(256) }),
  },
  { name: 'track: userId of 257 emoji', eventJson: withTrack({ userId: '\u{1F600}'.repeat(257) }) },
  { name: 'track: 32 properties', eventJson: withTrack({ properties: manyProperties(32) }) },
  {
    name: 'track: property string of 1024 chars',
    eventJson: withTrack({ properties: { s: 'x'.repeat(1024) } }),
  },
  {
    name: 'track: integer, negative and exponent numbers',
    eventJson: withTrack({ properties: { a: 1, b: -2.5, c: 1e300 } }),
  },
  {
    name: 'track: duplicate key keeps the last value',
    eventJson: json(track).replace('"name":"purchase"', '"name":"Bad Name","name":"purchase"'),
  },
  {
    name: 'exposure: configVersion written as 3.0',
    eventJson: withExposure({ configVersion: 3 }).replace(
      '"configVersion":3',
      '"configVersion":3.0',
    ),
  },
  { name: 'exposure: key of 64 chars', eventJson: withExposure({ variantKey: 'v'.repeat(64) }) },
  // Invalid: structure.
  { name: 'event is not an object', eventJson: json('purchase') },
  { name: 'event is null', eventJson: 'null' },
  { name: 'unknown type', eventJson: withTrack({ type: 'page' }) },
  { name: 'missing type', eventJson: without(track, 'type') },
  // Invalid: common fields.
  { name: 'track: missing eventId', eventJson: without(track, 'eventId') },
  { name: 'track: eventId not a uuid', eventJson: withTrack({ eventId: 'evt-1' }) },
  {
    name: 'track: eventId with version 0',
    eventJson: withTrack({ eventId: '5b0c4a2e-8f1d-0c3b-9a7e-2d6f1e0b9c11' }),
  },
  {
    name: 'track: eventId with trailing newline',
    eventJson: withTrack({ eventId: `${EVENT_ID}\n` }),
  },
  { name: 'track: empty userId', eventJson: withTrack({ userId: '' }) },
  { name: 'track: userId of 257 chars', eventJson: withTrack({ userId: 'u'.repeat(257) }) },
  { name: 'track: numeric userId', eventJson: withTrack({ userId: 42 }) },
  {
    name: 'track: timestamp without offset',
    eventJson: withTrack({ timestamp: '2026-11-27T12:00:00' }),
  },
  {
    name: 'track: timestamp without seconds',
    eventJson: withTrack({ timestamp: '2026-11-27T12:00Z' }),
  },
  { name: 'track: invalid date', eventJson: withTrack({ timestamp: '2026-02-30T12:00:00Z' }) },
  { name: 'track: non leap day', eventJson: withTrack({ timestamp: '2027-02-29T00:00:00Z' }) },
  { name: 'track: epoch number timestamp', eventJson: withTrack({ timestamp: 1764244800000 }) },
  { name: 'track: missing sdk', eventJson: without(track, 'sdk') },
  {
    name: 'track: wrong sdk name',
    eventJson: withTrack({ sdk: { name: 'other-sdk', version: '1.0.0' } }),
  },
  {
    name: 'track: empty sdk version',
    eventJson: withTrack({ sdk: { name: '@lever/sdk', version: '' } }),
  },
  {
    name: 'track: sdk version of 33 chars',
    eventJson: withTrack({ sdk: { name: '@lever/sdk', version: '1'.repeat(33) } }),
  },
  // Invalid: track.
  { name: 'track: missing name', eventJson: without(track, 'name') },
  { name: 'track: camelCase name', eventJson: withTrack({ name: 'addToCart' }) },
  { name: 'track: name starting with a digit', eventJson: withTrack({ name: '1st_purchase' }) },
  { name: 'track: name of 65 chars', eventJson: withTrack({ name: `a${'b'.repeat(64)}` }) },
  { name: 'track: properties null', eventJson: withTrack({ properties: null }) },
  { name: 'track: properties array', eventJson: withTrack({ properties: [1, 2] }) },
  { name: 'track: 33 properties', eventJson: withTrack({ properties: manyProperties(33) }) },
  { name: 'track: nested property', eventJson: withTrack({ properties: { cart: { items: 2 } } }) },
  { name: 'track: array of numbers property', eventJson: withTrack({ properties: { tags: [1] } }) },
  {
    name: 'track: nested array property',
    eventJson: withTrack({ properties: { tags: [['a']] } }),
  },
  {
    name: 'track: mixed array property',
    eventJson: withTrack({ properties: { tags: ['a', 1] } }),
  },
  {
    name: 'track: list of 101 strings',
    eventJson: withTrack({ properties: { productIds: Array.from({ length: 101 }, () => 'a') } }),
  },
  {
    name: 'track: list item of 65 chars',
    eventJson: withTrack({ properties: { productIds: ['x'.repeat(65)] } }),
  },
  { name: 'track: null property', eventJson: withTrack({ properties: { coupon: null } }) },
  {
    name: 'track: property string of 1025 chars',
    eventJson: withTrack({ properties: { s: 'x'.repeat(1025) } }),
  },
  { name: 'track: empty property key', eventJson: withTrack({ properties: { '': 1 } }) },
  {
    name: 'track: property key of 65 chars',
    eventJson: withTrack({ properties: { [`k${'x'.repeat(64)}`]: 1 } }),
  },
  {
    name: 'track: number that overflows to Infinity',
    eventJson: withTrack({ properties: { big: 0 } }).replace('"big":0', '"big":1e400'),
  },
  // Invalid: exposure.
  { name: 'exposure: missing experimentKey', eventJson: without(exposure, 'experimentKey') },
  {
    name: 'exposure: experimentKey not kebab-case',
    eventJson: withExposure({ experimentKey: 'Checkout_Button' }),
  },
  {
    name: 'exposure: variantKey with double dash',
    eventJson: withExposure({ variantKey: 'a--b' }),
  },
  { name: 'exposure: key of 65 chars', eventJson: withExposure({ variantKey: 'v'.repeat(65) }) },
  { name: 'exposure: configVersion 0', eventJson: withExposure({ configVersion: 0 }) },
  { name: 'exposure: configVersion 1.5', eventJson: withExposure({ configVersion: 1.5 }) },
  { name: 'exposure: configVersion as string', eventJson: withExposure({ configVersion: '3' }) },
  {
    name: 'exposure: configVersion above MAX_SAFE_INTEGER',
    eventJson: withExposure({ configVersion: 0 }).replace(
      '"configVersion":0',
      '"configVersion":9007199254740993',
    ),
  },
  { name: 'exposure: missing sdk', eventJson: without(exposure, 'sdk') },
];

export function buildEventCases(): EventCase[] {
  return RAW_CASES.map((c) => ({
    ...c,
    valid: collectorEventSchema.safeParse(JSON.parse(c.eventJson)).success,
  }));
}

export function renderEventCases(): string {
  return `${JSON.stringify(buildEventCases(), null, 2)}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await writeFile(EVENT_CASES_PATH, renderEventCases());
}
