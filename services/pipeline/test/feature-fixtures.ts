/**
 * Gold rows of user_features and product_features as Trino returns them, for the features-sync
 * and parity tests. The feature names are `fixture_*` placeholders: the real definitions belong to
 * the author (spec 003, 8.1). Environments are the seeded development and production ones.
 */
export const DEV_ENV = '00000000-0000-4000-8000-000000000020';
export const PROD_ENV = '00000000-0000-4000-8000-000000000021';

/** 2026-02-03T00:00:00Z, as `to_unixtime(data_through)` returns it. */
export const DATA_THROUGH = Date.UTC(2026, 1, 3) / 1000;

export const GOLD_COLUMNS = [
  { name: 'environment_id', type: 'varchar' },
  { name: 'key', type: 'varchar' },
  { name: 'data_through', type: 'double' },
  { name: 'feature_schema_version', type: 'varchar' },
  { name: 'features', type: 'map(varchar,double)' },
];

export type GoldValues = [string, string, number, string, Record<string, unknown>];

export function userRows(dataThrough = DATA_THROUGH, version = 'fixture-v1'): GoldValues[] {
  return [
    [DEV_ENV, 'u-001', dataThrough, version, { fixture_a: 1.5, fixture_b: 0 }],
    [DEV_ENV, 'u-002', dataThrough, version, { fixture_a: -2.25, fixture_b: 1e-9 }],
    [DEV_ENV, 'u-003', dataThrough, version, {}],
    [PROD_ENV, 'u-001', dataThrough, version, { fixture_a: 3, fixture_b: 0.1 }],
  ];
}

export function productRows(dataThrough = DATA_THROUGH, version = 'fixture-v1'): GoldValues[] {
  return [
    [DEV_ENV, 'prd-0001', dataThrough, version, { fixture_c: 0.333333333333 }],
    [DEV_ENV, 'prd-0002', dataThrough, version, { fixture_c: 12 }],
    [PROD_ENV, 'prd-0001', dataThrough, version, { fixture_c: 7 }],
  ];
}

/** Page handler of the fake Trino: user or product rows depending on the queried table. */
export function goldPages(users: GoldValues[], products: GoldValues[]) {
  return (body: string) => ({
    id: 'q',
    columns: GOLD_COLUMNS,
    data: body.includes('product_features') ? products : users,
  });
}
