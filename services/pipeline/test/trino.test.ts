import { afterEach, describe, expect, it } from 'vitest';

import { StepFailedError } from '../src/run.js';
import { queryTrino, trinoLiteral } from '../src/trino.js';
import { closeFakeTrino, fakeTrino } from './fake-trino.js';

afterEach(closeFakeTrino);

const columns = [
  { name: 'user_id', type: 'varchar' },
  { name: 'features', type: 'map(varchar, double)' },
];

describe('queryTrino', () => {
  it('follows nextUri until the last page and returns typed rows', async () => {
    const trino = await fakeTrino((_body, base) => [
      { id: 'q1', nextUri: `${base}/v1/statement/q1/1` },
      { id: 'q1', nextUri: `${base}/v1/statement/q1/2`, columns, data: [['u1', { a: 1 }]] },
      { id: 'q1', columns, data: [['u2', {}]] },
    ]);

    const rows = await queryTrino({ url: trino.url, user: 'lever-pipeline' }, 'SELECT 1');

    expect(rows).toEqual([
      { user_id: 'u1', features: { a: 1 } },
      { user_id: 'u2', features: {} },
    ]);
    expect(trino.seen.map((s) => s.url)).toEqual([
      '/v1/statement',
      '/v1/statement/q1/1',
      '/v1/statement/q1/2',
    ]);
    expect(trino.seen[0]?.method).toBe('POST');
    expect(trino.seen[0]?.body).toBe('SELECT 1');
    for (const s of trino.seen) expect(s.headers['x-trino-user']).toBe('lever-pipeline');
  });

  it('sends parameters as a prepared statement with EXECUTE ... USING', async () => {
    const trino = await fakeTrino(() => [{ id: 'q2', columns, data: [] }]);

    await queryTrino({ url: trino.url, user: 'p' }, 'SELECT * FROM t WHERE a = ? AND b = ?', [
      "o'brien",
      new Date('2026-02-03T00:00:00Z'),
    ]);

    expect(trino.seen[0]?.headers['x-trino-prepared-statement']).toBe(
      `stmt=${encodeURIComponent('SELECT * FROM t WHERE a = ? AND b = ?')}`,
    );
    expect(trino.seen[0]?.body).toBe(
      "EXECUTE stmt USING 'o''brien', TIMESTAMP '2026-02-03 00:00:00.000 UTC'",
    );
  });

  it('a Trino error becomes a failed step', async () => {
    const trino = await fakeTrino(() => [
      { id: 'q3', error: { message: 'Table not found', errorName: 'TABLE_NOT_FOUND' } },
    ]);
    const query = queryTrino({ url: trino.url, user: 'p' }, 'SELECT 1');
    await expect(query).rejects.toBeInstanceOf(StepFailedError);
    await expect(query).rejects.toThrow('TABLE_NOT_FOUND: Table not found');
  });

  it('an HTTP error or an unexpected response becomes a failed step', async () => {
    const down = await fakeTrino(() => [{}], 503);
    await expect(queryTrino({ url: down.url, user: 'p' }, 'SELECT 1')).rejects.toThrow('HTTP 503');
    await closeFakeTrino();
    const odd = await fakeTrino(() => [{ nope: true }]);
    await expect(queryTrino({ url: odd.url, user: 'p' }, 'SELECT 1')).rejects.toThrow(
      'unexpected response',
    );
    await closeFakeTrino();
    const short = await fakeTrino(() => [{ id: 'q', columns, data: [['only-one']] }]);
    await expect(queryTrino({ url: short.url, user: 'p' }, 'SELECT 1')).rejects.toThrow(
      'row without columns',
    );
  });
});

describe('trinoLiteral', () => {
  it('renders numbers, booleans and rejects non-finite numbers', () => {
    expect(trinoLiteral(3)).toBe('3');
    expect(trinoLiteral(true)).toBe('true');
    expect(trinoLiteral(false)).toBe('false');
    expect(() => trinoLiteral(Number.NaN)).toThrow(TypeError);
  });
});
