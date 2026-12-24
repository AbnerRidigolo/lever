import { ANALYSIS_FIXTURE_IDS, analysisFixtures, SEED_IDS } from '@lever/db';
import type { Citation } from '@lever/schemas';
import { describe, expect, it } from 'vitest';

import { verifyReport } from '../src/grounding/report.js';
import { MAX_TEXT_LENGTH } from '../src/grounding/normalize.js';
import {
  MAX_EXCERPT_LENGTH,
  MAX_PROBLEMS,
  verifyText,
  type GroundingResult,
} from '../src/grounding/verify.js';
import { ReadLedger } from '../src/tools/ledger.js';
import { effectUnit, metricUnit } from '../src/tools/units.js';

const ids = ANALYSIS_FIXTURE_IDS.clearWinner;
const conversion = ids.results['checkout-conversion:multi-step'];
const conversionControl = ids.results['checkout-conversion:one-page'];
const revenue = ids.results['revenue-per-user:multi-step'];
const errorRate = ids.results['checkout-error-rate:multi-step'];
const plan = SEED_IDS.checkoutLayoutExperiment;

/** The ledger after the tools read the `clearWinner` fixture and the plan of the seed. */
function buildLedger(): ReadLedger {
  const ledger = new ReadLedger();
  const resultIds = new Map<string, string>(Object.entries(ids.results));
  for (const row of analysisFixtures.clearWinner.results) {
    const type = row.metricKey === 'revenue-per-user' ? 'mean' : 'conversion';
    const effect = effectUnit(type);
    ledger.recordValues(
      'experiment_result',
      resultIds.get(`${row.metricKey}:${row.variantKey}`) ?? '',
      {
        users: { value: row.users, unit: 'count' },
        value: { value: row.value, unit: metricUnit(type) },
        deltaAbs: { value: row.deltaAbs, unit: effect },
        deltaRel: { value: row.deltaRel, unit: 'relative' },
        ciLow: { value: row.ciLow, unit: effect },
        ciHigh: { value: row.ciHigh, unit: effect },
        pValue: { value: row.pValue, unit: 'p_value' },
        pValueAdjusted: { value: row.pValueAdjusted, unit: 'p_value' },
      },
    );
  }
  ledger.recordValues('srm_check', ids.srmCheck, {
    pValue: { value: 0.94, unit: 'p_value' },
    excludedUsers: { value: 0, unit: 'count' },
  });
  ledger.recordValues('experiment_plan', plan, {
    plannedSampleSize: { value: 14_748, unit: 'count' },
    alpha: { value: 0.05, unit: 'proportion' },
    minimumDetectableEffect: { value: 0.02, unit: 'relative' },
    power: { value: 0.8, unit: 'proportion' },
  });
  ledger.recordIdentifiers('checkout-conversion', 'v2');
  ledger.recordDates(new Date('2026-12-01T00:00:00.000Z'));
  return ledger;
}
const ledger = buildLedger();

/** A citation with the stored value. */
function cite(source: Citation['source'], id: string, field: string): Citation {
  const stored = ledger.find(source, id, field);
  if (stored === undefined) throw new Error(`not in the ledger: ${source}.${field}`);
  return { source, id, field, value: stored.value };
}
const result = (id: string, field: string) => cite('experiment_result', id, field);

const codes = (outcome: GroundingResult) =>
  outcome.ok ? [] : outcome.problems.map((problem) => problem.code);
const check = (text: string, ...citations: Citation[]) =>
  codes(verifyText(text, citations, ledger));

describe('citations', () => {
  it('004/AC-2.1: a number without a citation fails', () => {
    expect(check('Foram 15.010 usuários.')).toEqual(['uncited']);
    expect(check('Foram 15.010 usuários.', result(conversion, 'users'))).toEqual([]);
    // Read by a tool, but not cited, next to a number that is.
    expect(check('Foram 15.010 usuários e p = 0,0011.', result(conversion, 'users'))).toEqual([
      'mismatch',
    ]);
    expect(check('Foram 777 usuários.', result(conversion, 'users'))).toEqual(['mismatch']);
  });

  it('004/AC-2.1: a citation of a record not read in this run fails', () => {
    const other = ANALYSIS_FIXTURE_IDS.guardrailWorse.results['checkout-conversion:multi-step'];
    const citation = { ...result(conversion, 'users'), id: other };
    expect(check('Sem números.', citation)).toEqual(['unknown_record']);
    // The id exists, but under another source.
    expect(
      check('Sem números.', {
        source: 'srm_check',
        id: conversion,
        field: 'pValue',
        value: 0.0011,
      }),
    ).toEqual(['unknown_record']);
  });

  it('004/AC-2.1: a citation whose value differs from the stored one fails', () => {
    const wrong = { ...result(conversion, 'users'), value: 15_011 };
    expect(check('Foram 15.011 usuários.', wrong)).toEqual(['citation_value', 'uncited']);
    // The control has no effect: the field is null and cannot be cited.
    expect(
      check('Sem números.', { ...result(conversionControl, 'users'), field: 'pValue', value: 0 }),
    ).toEqual(['citation_value']);
  });
});

describe('values', () => {
  it('004/AC-2.2: display rounding passes and a wrong last digit fails', () => {
    const p = result(conversion, 'pValueAdjusted');
    for (const text of ['p = 0,0011', 'p = 1,1e-3', 'p = 0,00110']) {
      expect(check(text, p)).toEqual([]);
    }
    for (const text of ['p = 0,0012', 'p = 0,002', 'p = 0.001', 'p = 0,00111']) {
      expect(check(text, p)).toEqual(['mismatch']);
    }
    const rate = result(conversion, 'value');
    for (const text of ['taxa de 11,2%', 'taxa de 11%', 'taxa de 0,112']) {
      expect(check(text, rate)).toEqual([]);
    }
    expect(check('taxa de 11,3%', rate)).toEqual(['mismatch']);
    // Counts are never rounded.
    const users = result(conversion, 'users');
    expect(check('15 mil usuários', users)).toEqual(['mismatch']);
    expect(check('15 mil usuários', result(conversionControl, 'users'))).toEqual([]);
    expect(check('receita de R$ 851,20', result(revenue, 'value'))).toEqual([]);
  });

  it('004/AC-2.2: a non-zero p-value shown as zero fails', () => {
    expect(check('p = 0,00', result(conversion, 'pValue'))).toEqual(['mismatch']);
    expect(check('p = 0', result(conversion, 'pValue'))).toEqual(['mismatch']);
    expect(check('0 usuários excluídos', cite('srm_check', ids.srmCheck, 'excludedUsers'))).toEqual(
      [],
    );
  });

  it('004/AC-2.2: an absolute effect written as a percentage fails and as p.p. passes', () => {
    const absolute = result(conversion, 'deltaAbs');
    const relative = result(conversion, 'deltaRel');
    expect(check('subiu 1,2 p.p.', absolute)).toEqual([]);
    expect(check('subiu 1,2%', absolute)).toEqual(['wrong_unit']);
    expect(check('subiu 1,2', absolute)).toEqual(['wrong_unit']);
    expect(check('subiu 12%', relative)).toEqual([]);
    expect(check('subiu 12 p.p.', relative)).toEqual(['wrong_unit']);
    expect(check('subiu 30,7%', result(revenue, 'deltaAbs'))).toEqual(['wrong_unit']);
    expect(check('R$ 15.010', result(conversion, 'users'))).toEqual(['wrong_unit']);
  });

  it('004/AC-2.2: a negative effect needs a minus sign or a decrease word', () => {
    const effect = result(errorRate, 'deltaRel');
    for (const text of [
      'variação de -1%',
      'variação de −1%',
      'queda de 1%',
      'queda de −1%',
      'A taxa de erro caiu 1%, sem efeito claro.',
      'The error rate dropped 1%.',
    ]) {
      expect(check(text, effect)).toEqual([]);
    }
    for (const text of [
      'variação de 1%',
      'variação de +1%',
      // The word belongs to another clause.
      'Houve queda na taxa. A variação foi de 1%.',
      'variação de pelo menos 1%',
    ]) {
      expect(check(text, effect)).toEqual(['wrong_sign']);
    }
    const positive = result(conversion, 'deltaRel');
    for (const text of ['queda de 12%', 'variação de -12%']) {
      expect(check(text, positive)).toEqual(['wrong_sign']);
    }
    // The interval keeps its own signs beside a clause of decrease.
    expect(
      check(
        'queda de 1% (IC: −0,34 p.p. a 0,30 p.p.)',
        effect,
        result(errorRate, 'ciLow'),
        result(errorRate, 'ciHigh'),
      ),
    ).toEqual([]);
  });

  it('004/AC-2.2: a decrease word requires a negative value for any cited field', () => {
    const plannedAlpha = cite('experiment_plan', plan, 'alpha');
    const mde = cite('experiment_plan', plan, 'minimumDetectableEffect');
    // Literal D8. A level (`para`) is rejected too, until the author decides otherwise.
    expect(check('A taxa caiu para 11,2%.', result(conversion, 'value'))).toEqual(['wrong_sign']);
    expect(check('A conversão teve queda de 11,2%.', result(conversion, 'value'))).toEqual([
      'wrong_sign',
    ]);
    expect(check('A variante perdeu 15.010 usuários.', result(conversion, 'users'))).toEqual([
      'wrong_sign',
    ]);
    expect(check('Queda de 5% na conversão.', plannedAlpha)).toEqual(['wrong_sign']);
    expect(check('A conversão caiu 2%.', mde)).toEqual(['wrong_sign']);
  });

  it.each([
    'A conversão caiu (12%).',
    'Queda na conversão (12%; efeito claro).',
    'A conversão caiu: 12%.',
    'A conversão caiu, no período, 12%.',
    'A conversão caiu e ficou em 12%.',
    'A conversão caiu aprox. 12%.',
    'Quedas:\n- conversão, 12%',
    'Foi 12%, uma queda.',
    'A conversão encolheu 12%.',
    'A conversão despencou 12%.',
    'A conversão desceu 12%.',
    'A conversão contraiu 12%.',
    'Houve retração de 12%.',
    'The conversion shrank 12%.',
    'variação de \u221212%',
    'variação de \uff0d12%',
  ])('004/AC-2.2: a positive effect told as a decrease fails: %s', (text) => {
    expect(check(text, result(conversion, 'deltaRel'))).toEqual(['wrong_sign']);
  });

  it('004/AC-2.2: a negative effect told as an increase fails', () => {
    const effect = result(errorRate, 'deltaRel');
    for (const text of ['a taxa subiu 1% abaixo do plano', 'aumento menor que o previsto de 1%']) {
      expect(check(text, effect)).toEqual(['wrong_sign']);
    }
  });

  it('004/AC-2.2: each clause and each labelled number keeps its own direction', () => {
    const up = result(conversion, 'deltaRel');
    const down = result(errorRate, 'deltaRel');
    expect(check('A conversão subiu 12% e a taxa de erro caiu 1%.', up, down)).toEqual([]);
    expect(check('A taxa caiu 1%. A conversão subiu 12%.', up, down)).toEqual([]);
    expect(
      check('A taxa caiu 1% (p = 0,0011).', down, result(conversion, 'pValueAdjusted')),
    ).toEqual([]);
    // The label must agree with the field.
    expect(check('Queda, com IC de 12%.', up)).toEqual(['wrong_sign']);
  });

  it('004/AC-2.2: one digit does not stand for a distant value', () => {
    const srm = cite('srm_check', ids.srmCheck, 'pValue');
    expect(check('p = 1', srm)).toEqual(['mismatch']);
    expect(check('p = 0,9', srm)).toEqual([]);
    const power = cite('experiment_plan', plan, 'power');
    expect(check('poder de 1', power)).toEqual(['mismatch']);
    expect(check('poder de 1e2%', power)).toContain('unverifiable');
    expect(check('R$ 1 mil', result(revenue, 'value'))).toEqual(['mismatch']);
  });

  it('004/AC-2.2: an amount reads an ambiguous separator as grouping', () => {
    const amounts = new ReadLedger();
    amounts.recordValues('experiment_result', conversion, {
      value: { value: 15.01, unit: 'amount' },
    });
    const citation = { ...result(conversion, 'value'), value: 15.01 };
    expect(codes(verifyText('R$ 15.010', [citation], amounts))).not.toEqual([]);
    expect(codes(verifyText('R$ 15,01', [citation], amounts))).toEqual([]);
  });

  it('004/AC-2.2: a sentence that ends in p.p. ends the clause', () => {
    const absolute = result(conversion, 'deltaAbs');
    expect(check('Subiu 1,2 p.p. A taxa de erro caiu.', absolute)).toEqual([]);
    expect(check('Foram 1,2 p.p. a menos.', absolute)).toEqual(['wrong_sign']);
  });
});

describe('derived numbers', () => {
  it('004/AC-2.5: the correct sum of users of two variants fails', () => {
    expect(
      check(
        'Ao todo, 30.010 usuários.',
        result(conversion, 'users'),
        result(conversionControl, 'users'),
      ),
    ).toEqual(['mismatch']);
    expect(check('metade dos usuários', result(conversion, 'users'))).toEqual(['unverifiable']);
  });

  it('004/AC-2.5: only an interval may state its 95% level', () => {
    const alpha = cite('experiment_plan', plan, 'alpha');
    expect(check('intervalo de 95%', alpha)).toEqual([]);
    expect(check('com 95% de confiança', alpha)).toEqual(['mismatch']);
    expect(check('intervalo de 90%', alpha)).toEqual(['mismatch']);
    expect(check('alfa de 5%', alpha)).toEqual([]);
  });
});

describe('results', () => {
  it('004/AC-2.1: summary and caveats are checked against the citations of the findings', () => {
    const report = {
      summary: 'A conversão subiu 1,2 p.p.',
      findings: [
        { text: 'Efeito de 1,2 p.p.', citations: [result(conversion, 'deltaAbs')] },
        { text: 'Foram 15.010 usuários.', citations: [result(conversion, 'users')] },
      ],
      caveats: ['Amostra de 15.010 usuários.'],
    };
    expect(verifyReport(report, ledger)).toEqual({ ok: true });

    const outcome = verifyReport(
      {
        summary: 'A receita subiu R$ 30,70.',
        findings: [
          // The value is cited by the other finding only.
          { text: 'Efeito de 1,2 p.p.', citations: [result(conversion, 'users')] },
          { text: 'Efeito.', citations: [result(conversion, 'deltaAbs')] },
        ],
        caveats: ['Tudo certo.', 'Só 777 usuários.'],
      },
      ledger,
    );
    if (outcome.ok) throw new Error('expected problems');
    expect(outcome.problems.map(({ code, path }) => [code, path])).toEqual([
      ['mismatch', 'summary'],
      ['mismatch', 'findings[0]'],
      ['mismatch', 'caveats[1]'],
    ]);
  });

  it('004/AC-2.3: the result lists every problem of the text', () => {
    const outcome = verifyText(
      'Subiu 1,2%. Foram 777 usuários, o dobro do previsto.',
      [
        result(conversion, 'deltaAbs'),
        { ...result(conversion, 'users'), value: 1 },
        { ...result(conversion, 'users'), id: plan },
      ],
      ledger,
    );
    expect(outcome).toEqual({
      ok: false,
      problems: [
        {
          code: 'citation_value',
          path: 'text',
          subject: 'experiment_result.users',
          excerpt: '',
        },
        {
          code: 'unknown_record',
          path: 'text',
          subject: 'experiment_result.users',
          excerpt: '',
        },
        { code: 'wrong_unit', path: 'text', subject: '1,2%', excerpt: 'Subiu 1,2%' },
        { code: 'mismatch', path: 'text', subject: '777', excerpt: 'Foram 777 usuários' },
        {
          code: 'unverifiable',
          path: 'text',
          subject: 'dobro',
          excerpt: 'o dobro do previsto',
        },
      ],
    });
  });

  it('004/AC-2.3: the size of the problems is bounded', () => {
    const outcome = verifyText('1 '.repeat(3_900), [], ledger);
    if (outcome.ok) throw new Error('expected problems');
    expect(outcome.problems).toHaveLength(MAX_PROBLEMS);
    for (const { excerpt } of outcome.problems) {
      expect(excerpt.length).toBeLessThanOrEqual(MAX_EXCERPT_LENGTH);
    }
    const long = verifyText(`${'palavra '.repeat(40)}777 ${'palavra '.repeat(40)}`, [], ledger);
    expect(long.ok ? '' : long.problems[0]?.excerpt).toContain('777');
  });

  it('004/NFR-005: a long text is rejected without being read, and spaces are cheap', () => {
    expect(check('a'.repeat(MAX_TEXT_LENGTH + 1))).toEqual(['too_long']);
    // Quadratic before: this took seconds at 80,000 spaces. The size is now capped as well.
    const spaces = ' '.repeat(MAX_TEXT_LENGTH - 20);
    expect(check(`subiu${spaces}777 usuários`)).toEqual(['uncited']);
  });

  it('004/NFR-005: text without numbers passes', () => {
    expect(check('As duas variantes se comportaram bem.')).toEqual([]);
    expect(check('O v2 usa checkout-conversion, com dados até 01/12/2026.')).toEqual([]);
  });
});
