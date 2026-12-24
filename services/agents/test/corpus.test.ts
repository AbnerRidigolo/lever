import { describe, expect, it } from 'vitest';

import { verifyText } from '../src/grounding/verify.js';
import {
  buildCorpusLedger,
  FINE_VALUES,
  INVENTED_FINE,
  INVENTED_ROUND,
  INVERTED_FINE,
  INVERTED_ROUND,
  MUST_PASS,
  REJECTED_BY_LITERAL_D8,
  REJECTED_FOR_SAFETY,
  ROUND_VALUES,
  type CorpusValues,
} from './grounding-corpus.js';

/** Codes of the problems of a text that cites everything in the ledger. */
function codesOver(values: CorpusValues) {
  const { ledger, citations } = buildCorpusLedger(values);
  return (text: string): string[] => {
    const outcome = verifyText(text, citations, ledger);
    return outcome.ok ? [] : outcome.problems.map(({ code }) => code);
  };
}
const round = codesOver(ROUND_VALUES);
const fine = codesOver(FINE_VALUES);

describe('grounding corpus', () => {
  it('004/AC-2.2: the corpus of correct sentences has at least 40', () => {
    expect(new Set(MUST_PASS).size).toBeGreaterThanOrEqual(40);
  });

  it.each(MUST_PASS)('004/AC-2.2: must pass: %s', (text) => {
    expect(fine(text)).toEqual([]);
  });

  it.each(REJECTED_BY_LITERAL_D8)('004/AC-2.2: rejected by literal D8: %s', (text) => {
    expect(fine(text)).toContain('wrong_sign');
  });

  it.each(REJECTED_FOR_SAFETY)('004/AC-2.2: rejected for safety: %s', (text) => {
    expect(fine(text)).toContain('wrong_sign');
  });

  it.each(INVERTED_ROUND)('004/AC-2.2: must fail, inverted: %s', (text) => {
    expect(round(text)).toContain('wrong_sign');
  });

  it.each(INVERTED_FINE)('004/AC-2.2: must fail, inverted (second review): %s', (text) => {
    expect(fine(text)).toContain('wrong_sign');
  });

  it.each(INVENTED_ROUND)('004/AC-2.5: must fail, invented: %s', (text) => {
    expect(round(text)).not.toEqual([]);
  });

  it.each(INVENTED_FINE)('004/AC-2.5: must fail, invented (second review): %s', (text) => {
    expect(fine(text)).not.toEqual([]);
  });
});
