import { describe, expect, it } from 'vitest';

import { extractNumbers, type ExtractedNumber } from '../src/grounding/extract.js';

const extract = (text: string, identifiers: string[] = [], dates: string[] = []) =>
  extractNumbers(text, { identifiers, dates });

function only(text: string): ExtractedNumber {
  const numbers = extract(text);
  if (numbers.length !== 1 || numbers[0] === undefined) {
    throw new Error(`expected one number in "${text}": ${JSON.stringify(numbers)}`);
  }
  return numbers[0];
}

const texts = (text: string, identifiers: string[] = [], dates: string[] = []) =>
  extract(text, identifiers, dates).map((number) => number.text);

describe('extractNumbers', () => {
  it.each([
    // text, value, decimals, step, unit, sign
    ['subiu 12,3%', 12.3, 1, 0.1, 'percent', null],
    ['subiu 12.3 %', 12.3, 1, 0.1, 'percent', null],
    ['subiu 12.3\u00a0%.', 12.3, 1, 0.1, 'percent', null],
    ['subiu 12 por cento', 12, 0, 1, 'percent', null],
    ['p = 0,123', 0.123, 3, 0.001, 'none', null],
    ['p = 0.123.', 0.123, 3, 0.001, 'none', null],
    ['p=.05', 0.05, 2, 0.01, 'none', null],
    ['subiu 12,3 p.p.', 12.3, 1, 0.1, 'points', null],
    ['subiu 12.3 pp', 12.3, 1, 0.1, 'points', null],
    ['subiu 1,2 ponto percentual', 1.2, 1, 0.1, 'points', null],
    ['subiu 1,2 pontos percentuais', 1.2, 1, 0.1, 'points', null],
    ['total de 1.234,56', 1234.56, 2, 0.01, 'none', null],
    ['total de 1,234.56', 1234.56, 2, 0.01, 'none', null],
    ['total de 1.234.567', 1_234_567, 0, 1, 'none', null],
    ['total de 15010 usuários', 15_010, 0, 1, 'none', null],
    ['receita de R$ 820,50', 820.5, 2, 0.01, 'currency', null],
    ['receita de R$ -5,10', 5.1, 2, 0.01, 'currency', '-'],
    ['receita de -R$ 5,10', 5.1, 2, 0.01, 'currency', '-'],
    ['com 15 mil usuários', 15_000, 0, 1_000, 'none', null],
    ['com 1,2 milhão de usuários', 1_200_000, 1, 100_000, 'none', null],
    ['p = 1e-4', 0.0001, 4, 0.0001, 'none', null],
    ['p = 2,7e\u22126', 0.0000027, 7, 1e-7, 'none', null],
    ['efeito de \u22120,34 p.p.', 0.34, 2, 0.01, 'points', '-'],
    ['efeito de -0,34 p.p.', 0.34, 2, 0.01, 'points', '-'],
    ['efeito de +1,2%', 1.2, 1, 0.1, 'percent', '+'],
  ] as const)(
    '004/AC-2.2: normalizes pt-BR and en number formats: %s',
    (text, value, decimals, step, unit, sign) => {
      const number = only(text);
      expect(number).toMatchObject({ unit, sign });
      expect(number.readings).toHaveLength(1);
      expect(number.readings[0]?.value).toBeCloseTo(value, 12);
      expect(number.readings[0]?.step).toBeCloseTo(step, 12);
      expect(number.readings[0]?.decimals).toBe(decimals);
    },
  );

  it('004/AC-2.2: reports the position of each number, in order', () => {
    const text = 'De 0,1 a 0,3 (metade), com −2%.';
    const numbers = extract(text);
    expect(numbers.map((number) => number.text)).toEqual(['0,1', '0,3', 'metade', '−2%']);
    for (const { start, end, text: written } of numbers) {
      expect(text.slice(start, end)).toBe(written);
    }
  });

  it('004/AC-2.2: an ambiguous separator yields both readings', () => {
    for (const text of ['1.234', '1,234']) {
      expect(only(text).readings).toEqual([
        { value: 1234, decimals: 0, step: 1 },
        { value: 1.234, decimals: 3, step: 0.001 },
      ]);
    }
    // A leading zero or a group of another size leaves a single reading.
    for (const text of ['0.234', '1.23', '1234,567']) expect(only(text).readings).toHaveLength(1);
    // No reading at all.
    for (const text of ['1.2.3', '1.23.456', '1,234.567,8']) {
      expect(only(text).readings).toEqual([]);
    }
  });

  it('004/AC-2.2: a dash between numbers is a range, not a sign', () => {
    expect(extract('de 10-20 e 1%–2%').map((number) => number.sign)).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect(extract('[-0,34 p.p., 0,30 p.p.]').map((number) => number.sign)).toEqual(['-', null]);
  });

  it('004/AC-2.2: identifiers and dates read by the tools are not numbers', () => {
    const identifiers = ['v2', 'v2-large', 'Retention 7 days', 'checkout-layout'];
    expect(texts('O V2 perdeu do v2-large em Retention 7 days.', identifiers)).toEqual([]);
    const dates = ['2026-12-01'];
    expect(
      texts(
        'Dados até 2026-12-01, 01/12/2026, 1/12/2026, 1 de dezembro, 1º de dezembro de 2026.',
        [],
        dates,
      ),
    ).toEqual([]);
    // Another day, a possible fraction and a day glued to more digits are numbers.
    expect(texts('Até 2026-12-02', [], dates)).not.toEqual([]);
    expect(texts('1/12 dos usuários', [], dates)).toEqual(['1/12']);
    expect(texts('2026-12-011', [], dates)).not.toEqual([]);
    // An identifier made only of digits could hide any number.
    expect(texts('com 12 usuários', ['12'])).toEqual(['12']);
  });

  it('004/AC-2.2: a number glued to an unknown identifier is still extracted', () => {
    expect(texts('O v3 e o p95', ['v2'])).toEqual(['3', '95']);
    expect(texts('v22 e xv2', ['v2'])).toEqual(['22', '2']);
    expect(texts('v2-9', ['v2'])).toEqual(['9']);
  });

  it.each([
    'metade dos usuários',
    'o dobro da taxa',
    'a taxa dobrou',
    'um terço dos usuários',
    'dois terços dos usuários',
    'três quartos dos usuários',
    'doze por cento',
    'Doze vírgula três por cento',
    'vinte e cinco por cento',
    'meio ponto percentual',
    'dois p.p.',
    'três vezes maior',
    '2x maior',
    '3 vezes maior',
    '1/3 dos usuários',
    '5‰',
    '½ dos usuários',
    '١٢ usuários',
    'quinze mil usuários',
    'mil usuários',
    'duzentos e dez usuários',
    'half of the users',
    'me\u0301dia de tre\u0302s vezes',
  ])(
    '004/AC-2.5: fractions, multiples and spelled numbers with a unit are extracted as unverifiable: %s',
    (text) => {
      expect(only(text).readings).toEqual([]);
    },
  );

  it('004/AC-2.5: simple counts in words are not numbers', () => {
    expect(texts('As duas variantes e uma métrica, em um experimento seguro.')).toEqual([]);
    expect(texts('A milha, o milagre e o centro.')).toEqual([]);
  });
});
