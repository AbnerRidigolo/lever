import type { Citation } from '@lever/schemas';

import type { ReadLedger, ReadValue, ValueUnit } from '../tools/ledger.js';
import { extractNumbers, type ExtractedNumber, type WrittenUnit } from './extract.js';

export const GROUNDING_PROBLEM_CODES = [
  /** The text has a number and no valid citation. */
  'uncited',
  /** A number of the text matches no cited value. */
  'mismatch',
  /** The value is cited but written in another unit, such as `%` for `p.p.`. */
  'wrong_unit',
  /** The value is cited but its direction is missing or inverted. */
  'wrong_sign',
  /** A citation of a record that no tool read in this run. */
  'unknown_record',
  /** A citation whose value is not the stored one. */
  'citation_value',
  /** A fraction, a multiple or a number in words. */
  'unverifiable',
] as const;
export type GroundingProblemCode = (typeof GROUNDING_PROBLEM_CODES)[number];

/** One problem, with what the `revise` node needs to send back to the model (AC-2.3). */
export interface GroundingProblem {
  code: GroundingProblemCode;
  /** Where it is: `text`, `summary`, `findings[0]`, `caveats[1]`. */
  path: string;
  /** The number as written, or the citation as `source.field`. */
  subject: string;
  /** Clause of the text around the number; empty for a citation. */
  excerpt: string;
}

export type GroundingResult = { ok: true } | { ok: false; problems: readonly GroundingProblem[] };

export const toResult = (problems: readonly GroundingProblem[]): GroundingResult =>
  problems.length === 0 ? { ok: true } : { ok: false, problems };

/** Factor from the stored value to the written one, per unit; a missing pair is not allowed. */
const SCALES: Record<ValueUnit, Partial<Record<WrittenUnit, number>>> = {
  count: { none: 1 },
  proportion: { none: 1, percent: 100 },
  relative: { none: 1, percent: 100 },
  points: { none: 1, points: 100 },
  amount: { none: 1, currency: 1 },
  p_value: { none: 1 },
};

/** Fields that measure a change: the only ones where a word of decrease means a sign. */
const EFFECT_FIELDS: ReadonlySet<string> = new Set(['deltaAbs', 'deltaRel', 'ciLow', 'ciHigh']);

const CLAUSE_BOUNDARY =
  /[;:()[\]\n]|[!?]|(?<!p\.?\s?p)\.(?=\s|$)|\.(?=\s+\p{Lu})|,(?!\d)|\s(?:e|mas|porém|enquanto|com|and|but|while|with)(?=\s)/gu;

const DECREASE_WORD = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[
    'quedas?|ca(?:i|iu|em|íram|ir|indo)|reduç(?:ão|ões)|reduz(?:iu|iram|ir|em|indo|id[oa]s?)?',
    'diminu(?:i|iu|íram|em|ir|indo|ição|ições)|recu(?:o|os|a|ou|aram|ar)|baix(?:a|ou|aram|ar)',
    'perd(?:a|as|e|eu|eram)|decréscimos?|(?<!(?:pelo|ao)\\s)menos|menor(?:es)?|inferior(?:es)?',
    'abaixo|negativ[oa]s?',
    'decreas(?:e|es|ed|ing)|drop(?:s|ped)?|f[ae]ll(?:s|en)?|declin(?:e|es|ed)',
    'reduc(?:e|es|ed|tions?)|lower(?:s|ed)?|(?<!at\\s)less|down|below|negative|loss(?:es)?',
  ].join('|')})(?![\\p{L}\\p{N}])`,
  'iu',
);

/** The clause that holds the number, for direction words and for the excerpt. */
function clauseAround(text: string, { start, end }: ExtractedNumber): string {
  let from = 0;
  for (const boundary of text.matchAll(CLAUSE_BOUNDARY)) {
    const boundaryEnd = boundary.index + boundary[0].length;
    if (boundaryEnd <= start) from = boundaryEnd;
    // The full stop after `p.p.` belongs to both the number and the end of the sentence.
    else if (boundary.index >= end - 1) return text.slice(from, boundary.index).trim();
  }
  return text.slice(from).trim();
}

/** Whether a reading shows the stored value, ignoring the sign, at the precision written. */
function shows(number: ExtractedNumber, stored: ReadValue, scale: number): boolean {
  const expected = Math.abs(stored.value) * scale;
  return number.readings.some(({ value, step }) => {
    // Rounding never turns a value into zero: `p = 0,00` would claim certainty.
    if (value === 0 || expected === 0) return value === expected;
    const slack = Math.max(value, expected) * 1e-9;
    const tolerance = stored.unit === 'count' ? 0 : step / 2;
    return Math.abs(value - expected) <= tolerance + slack;
  });
}

function signMatches(number: ExtractedNumber, stored: ReadValue, clause: string): boolean {
  const decreases = EFFECT_FIELDS.has(stored.field) && DECREASE_WORD.test(clause);
  if (stored.value < 0) return number.sign === '-' || (number.sign === null && decreases);
  if (stored.value === 0) return true;
  return number.sign !== '-' && !decreases;
}

function checkNumber(
  number: ExtractedNumber,
  clause: string,
  cited: readonly ReadValue[],
): GroundingProblemCode | null {
  if (number.readings.length === 0) return 'unverifiable';

  const showsInItsUnit = (stored: ReadValue): boolean => {
    const scale = SCALES[stored.unit][number.unit];
    return scale !== undefined && shows(number, stored, scale);
  };
  const sameValue = cited.filter(showsInItsUnit);
  if (sameValue.some((stored) => signMatches(number, stored, clause))) return null;
  if (sameValue.length > 0) return 'wrong_sign';
  if (cited.some((stored) => shows(number, stored, 1) || shows(number, stored, 100))) {
    return 'wrong_unit';
  }
  return cited.length === 0 ? 'uncited' : 'mismatch';
}

/** The stored values behind the citations, and the citations that point nowhere. */
export function resolveCitations(
  citations: readonly Citation[],
  ledger: ReadLedger,
  path: string,
): { cited: ReadValue[]; problems: GroundingProblem[] } {
  const cited: ReadValue[] = [];
  const problems: GroundingProblem[] = [];
  for (const { source, id, field, value } of citations) {
    const stored = ledger.find(source, id, field);
    if (stored?.value === value) {
      cited.push(stored);
      continue;
    }
    problems.push({
      code: ledger.hasRecord(source, id) ? 'citation_value' : 'unknown_record',
      path,
      subject: `${source}.${field}`,
      excerpt: '',
    });
  }
  return { cited, problems };
}

/** Checks every number of a text against the values it may use (AC-2.2). */
export function checkNumbers(
  text: string,
  cited: readonly ReadValue[],
  ledger: ReadLedger,
  path: string,
): GroundingProblem[] {
  const normalized = text.normalize('NFC');
  return extractNumbers(normalized, ledger).flatMap((number) => {
    const clause = clauseAround(normalized, number);
    const code = checkNumber(number, clause, cited);
    return code === null ? [] : [{ code, path, subject: number.text, excerpt: clause }];
  });
}

/**
 * Deterministic verifier (AC-2.1, AC-2.2): every number of the text must show a cited value,
 * and every citation must be a value read in this run. It lists all the problems. It cannot
 * tell whether the sentence gives the number to the right metric; the eval set covers that.
 */
export function verifyText(
  text: string,
  citations: readonly Citation[],
  ledger: ReadLedger,
): GroundingResult {
  const { cited, problems } = resolveCitations(citations, ledger, 'text');
  return toResult([...problems, ...checkNumbers(text, cited, ledger, 'text')]);
}
