import type { Citation } from '@lever/schemas';

import type { ReadLedger, ReadValue, ValueUnit } from '../tools/ledger.js';
import { signMatches, splitClauses, type Direction } from './direction.js';
import { extractNumbers, type ExtractedNumber, type WrittenUnit } from './extract.js';
import { MAX_TEXT_LENGTH } from './normalize.js';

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
  /** A fraction, a multiple, a number in words or any form the extractor does not know. */
  'unverifiable',
  /** The text is above `MAX_TEXT_LENGTH` and was not read. */
  'too_long',
] as const;
export type GroundingProblemCode = (typeof GROUNDING_PROBLEM_CODES)[number];

/** One problem, with what the `revise` node needs to send back to the model (AC-2.3). */
export interface GroundingProblem {
  code: GroundingProblemCode;
  /** Where it is: `text`, `summary`, `findings[0]`, `caveats[1]`. */
  path: string;
  /** The number as written, or the citation as `source.field`. */
  subject: string;
  /** Clause of the normalized text around the number, cut short; empty for a citation. */
  excerpt: string;
}

export type GroundingResult = { ok: true } | { ok: false; problems: readonly GroundingProblem[] };

/** They go back to the model in `revise`, so their size is bounded. */
export const MAX_PROBLEMS = 20;
export const MAX_EXCERPT_LENGTH = 120;

export const toResult = (problems: readonly GroundingProblem[]): GroundingResult =>
  problems.length === 0 ? { ok: true } : { ok: false, problems: problems.slice(0, MAX_PROBLEMS) };

/** Factor from the stored value to the written one, per unit; a missing pair is not allowed. */
const SCALES: Record<ValueUnit, Partial<Record<WrittenUnit, number>>> = {
  count: { none: 1 },
  proportion: { none: 1, percent: 100 },
  relative: { none: 1, percent: 100 },
  points: { none: 1, points: 100 },
  amount: { none: 1, currency: 1 },
  p_value: { none: 1 },
};

/**
 * Largest error that rounding may hide, relative to the stored value. Without it, a number with
 * one digit accepts too much: `p = 1` for 0.94.
 */
const MAX_ROUNDING = 0.05;

const CLAUSE_BOUNDARY =
  /[;:()[\]\n]|[!?]|(?<!p\.?\s?p)\.(?=\s|$)|\.(?=\s+\p{Lu})|,(?!\d)|\s(?:e|mas|porém|enquanto|com|and|but|while|with)(?=\s)/gu;

/** The clause that holds the number, for the reader; at most `MAX_EXCERPT_LENGTH` long. */
function excerptAround(text: string, { start, end }: ExtractedNumber): string {
  const offset = Math.max(0, start - MAX_EXCERPT_LENGTH);
  const nearby = text.slice(offset, end + MAX_EXCERPT_LENGTH);
  let from = 0;
  let to = nearby.length;
  for (const boundary of nearby.matchAll(CLAUSE_BOUNDARY)) {
    const boundaryEnd = boundary.index + boundary[0].length;
    if (boundaryEnd <= start - offset) from = boundaryEnd;
    // The full stop after `p.p.` belongs to both the number and the end of the sentence.
    else if (boundary.index >= end - offset - 1) {
      to = boundary.index;
      break;
    }
  }
  // Keeps the number inside when the clause is longer than the limit.
  from = Math.max(from, Math.min(end - offset, to) - MAX_EXCERPT_LENGTH);
  return nearby.slice(from, Math.min(to, from + MAX_EXCERPT_LENGTH)).trim();
}

/** Whether a reading shows the stored value, ignoring the sign, at the precision written. */
function shows(number: ExtractedNumber, stored: ReadValue, scale: number): boolean {
  const expected = Math.abs(stored.value) * scale;
  // In an amount, `R$ 15.010` reads as fifteen thousand: only the grouped reading counts.
  const readings = stored.unit === 'amount' ? number.readings.slice(0, 1) : number.readings;
  return readings.some(({ value, step }) => {
    // Rounding never turns a value into zero: `p = 0,00` would claim certainty.
    if (value === 0 || expected === 0) return value === expected;
    const slack = Math.max(value, expected) * 1e-9;
    const tolerance = stored.unit === 'count' ? 0 : Math.min(step / 2, expected * MAX_ROUNDING);
    return Math.abs(value - expected) <= tolerance + slack;
  });
}

function checkNumber(
  text: string,
  number: ExtractedNumber,
  direction: Direction,
  cited: readonly ReadValue[],
): GroundingProblemCode | null {
  if (number.readings.length === 0) return 'unverifiable';

  const showsInItsUnit = (stored: ReadValue): boolean => {
    const scale = SCALES[stored.unit][number.unit];
    return scale !== undefined && shows(number, stored, scale);
  };
  const sameValue = cited.filter(showsInItsUnit);
  if (sameValue.some((stored) => signMatches(text, number, stored, direction))) return null;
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
  if (text.length > MAX_TEXT_LENGTH) return [{ code: 'too_long', path, subject: '', excerpt: '' }];
  const { text: normalized, numbers } = extractNumbers(text, ledger);
  const clauses = splitClauses(normalized);
  const problems: GroundingProblem[] = [];
  for (const number of numbers) {
    const clause = clauses.find(({ end }) => number.start < end);
    const direction = clause?.direction ?? { decrease: false, increase: false };
    const code = checkNumber(normalized, number, direction, cited);
    if (code === null) continue;
    problems.push({
      code,
      path,
      subject: number.text.slice(0, MAX_EXCERPT_LENGTH),
      excerpt: excerptAround(normalized, number),
    });
    if (problems.length === MAX_PROBLEMS) break;
  }
  return problems;
}

/**
 * Deterministic verifier (AC-2.1, AC-2.2): every number of the text must show a cited value,
 * and every citation must be a value read in this run. It lists every problem, up to
 * `MAX_PROBLEMS`. It cannot tell whether the sentence gives the number to the right metric; the eval set covers that.
 */
export function verifyText(
  text: string,
  citations: readonly Citation[],
  ledger: ReadLedger,
): GroundingResult {
  const { cited, problems } = resolveCitations(citations, ledger, 'text');
  return toResult([...problems, ...checkNumbers(text, cited, ledger, 'text')]);
}
