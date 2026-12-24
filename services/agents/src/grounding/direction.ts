import type { ReadValue } from '../tools/ledger.js';
import type { ExtractedNumber } from './extract.js';
import { foldWord } from './normalize.js';

/** Stems without accents; a word that starts with one states a decrease. */
const DECREASE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[
    '(?:qued|perd|recu|redu[cz]|diminu|decr[ea]sc|decresc|decai|encolh|despenc|desab|despiqu)\\p{L}*',
    '(?:contrai|contracao|contracoes|retra[ic]|regred|regress|afund|tomb|derret|encurt)\\p{L}*',
    'ca(?:i|iu|em|iram|ir|indo|ia|iam|id[oa]s?)|desc(?:e|em|eu|er|eram|ia|iam|endo|id[oa]s?)',
    'baix(?:a|as|ou|am|aram|ar|ando)|(?<!(?:pelo|ao) )menos|menor(?:es)?|inferior(?:es)?',
    'abaixo|aquem|negativ[oa]s?|pior(?:es|a|ou|aram|ar)?',
    '(?:decreas|declin|dropp|reduc|shr[aiu]nk|plung|plumm|tumbl|slump|contract|dimin|dwindl)\\p{L}*',
    'drops?|f[ae]ll(?:s|en|ing)?|lower(?:s|ed|ing)?|(?<!at )less|fewer|down|below|under|negative',
    'los(?:s|ses|t|e|es|ing)|s[aiu]nk(?:s|ing)?|slid(?:e|es|ing)?|slipp?(?:s|ed|ing)?|dip(?:s|ped)?',
    'worse|worsened|minus',
  ].join('|')})(?![\\p{L}\\p{N}])`,
  'iu',
);

const INCREASE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[
    '(?:aument|cresc|acresc|elev|ganh|avanc|dispar|salt|increas|climb|surg|soar|jump)\\p{L}*',
    'sub(?:iu|ir|iram|indo|ia|iam|e|id[oa]s?)|sobe|sobem|altas?|maior(?:es)?|superior(?:es)?',
    'acima|a mais|positiv[oa]s?|r[io]s(?:e|es|en|ing)|gr(?:ew|ow|ows|own|owth|owing)',
    'gain(?:s|ed)?|up|above|more|higher|positive',
  ].join('|')})(?![\\p{L}\\p{N}])`,
  'iu',
);

export interface Direction {
  decrease: boolean;
  increase: boolean;
}

/** A full stop ends a sentence only before a capital letter: `aprox. 12%` goes on. */
const SENTENCE_END = /(?<=[.!?…]["'”’»)\]]*)[ \n]+(?=["'“‘«([]*(?!(?:R|US)\$)\p{Lu})/u;
/** Where a sentence may change subject. */
const CLAUSE_END =
  /(?<=[;\n])|(?<=[.!?…]) (?=\p{Ll})| (?=(?:e|mas|porém|enquanto|já|and|but|while|whereas) )/u;

interface Clause {
  start: number;
  end: number;
  direction: Direction;
}

function directionOf(text: string): Direction {
  const folded = foldWord(text);
  return { decrease: DECREASE.test(folded), increase: INCREASE.test(folded) };
}

/** The parts of `text`, with positions, cut at `boundary`. */
function* cut(text: string, boundary: RegExp, offset: number): Generator<[string, number]> {
  let from = 0;
  for (const match of text.matchAll(new RegExp(boundary, 'gu'))) {
    yield [text.slice(from, match.index), offset + from];
    from = match.index;
  }
  yield [text.slice(from), offset + from];
}

/**
 * Splits a text into the clauses that share a direction. Commas, colons and parentheses never
 * separate a number from the verb (`caiu (12%)`, `caiu, no período, 12%`). A conjunction, a
 * semicolon or a line break does, but only when both sides have a number and a direction.
 */
export function splitClauses(text: string): Clause[] {
  const clauses: Clause[] = [];
  for (const [sentence, sentenceStart] of cut(text, SENTENCE_END, 0)) {
    let open: { start: number; text: string } | null = null;
    const complete = (part: string): boolean => {
      const { decrease, increase } = directionOf(part);
      return /\p{N}/u.test(part) && (decrease || increase);
    };
    const close = (clause: { start: number; text: string }): void => {
      clauses.push({
        start: clause.start,
        end: clause.start + clause.text.length,
        direction: directionOf(clause.text),
      });
    };
    for (const [part, start] of cut(sentence, CLAUSE_END, sentenceStart)) {
      if (open === null) open = { start, text: part };
      else if (complete(open.text) && complete(part)) {
        close(open);
        open = { start, text: part };
      } else open.text += part;
    }
    if (open !== null) close(open);
  }
  return clauses;
}

const P_LABEL =
  /(?<![\p{L}\p{N}])(?:p|p[- ]valor|valor[- ]p|p[- ]value)(?: (?:ajustado|adjusted))?(?: ?=| de| of)? ?$/iu;
/** `IC`, then only numbers and the words that join the two ends. */
const INTERVAL_LABEL =
  /(?<!\p{L})(?:IC|CI|intervalo de confiança|confidence interval)(?::| de| entre| of| from| between)?(?:[^\p{L}]|(?<!\p{L})(?:p\.p|pp|a|e|até|to|and|R(?=\$)|US(?=\$))(?!\p{L}))*$/u;

/**
 * Whether the number is introduced by its own label (`caiu 1% (p = 0,43; IC −0,34 a 0,30)`), so
 * the verb before it is not about it. The label must agree with the field cited.
 */
function hasOwnLabel(text: string, number: ExtractedNumber, stored: ReadValue): boolean {
  const before = text.slice(Math.max(0, number.start - 100), number.start);
  if (stored.unit === 'p_value') return P_LABEL.test(before);
  return (stored.field === 'ciLow' || stored.field === 'ciHigh') && INTERVAL_LABEL.test(before);
}

/**
 * The sign rule of plan D8, literally: a word of decrease requires a negative value, whatever
 * the field, and a negative value requires a minus sign or a word of decrease. So a level
 * (`caiu para 11,2%`) is rejected; allowing it is the author's decision and would go here.
 */
export function signMatches(
  text: string,
  number: ExtractedNumber,
  stored: ReadValue,
  clause: Direction,
): boolean {
  const { decrease, increase } = hasOwnLabel(text, number, stored)
    ? { decrease: false, increase: false }
    : clause;
  if (stored.value < 0) {
    return number.sign === '-' || (number.sign === null && decrease && !increase);
  }
  return number.sign !== '-' && !decrease;
}
