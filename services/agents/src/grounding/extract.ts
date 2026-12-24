import { MASK, normalizeText } from './normalize.js';
import { findNumberWords } from './number-words.js';

/** Unit written next to a number. */
export type WrittenUnit = 'none' | 'percent' | 'points' | 'currency';

/** One way to read a numeral. Values carry no sign; see `ExtractedNumber.sign`. */
export interface NumberReading {
  value: number;
  /** Digits written after the decimal separator. */
  decimals: number;
  /** Weight of the last digit written: rounding hides at most half of it. */
  step: number;
}

export interface ExtractedNumber {
  /** The number as written in the normalized text, with sign and unit. */
  text: string;
  start: number;
  end: number;
  unit: WrittenUnit;
  sign: '-' | '+' | null;
  /**
   * Two readings when the separator is ambiguous (`1.234`), the grouped one first; one is enough
   * to check. None when the number cannot be checked: it is always a problem (AC-2.5).
   */
  readings: readonly NumberReading[];
}

export interface Extraction {
  /** The text the positions refer to; see `normalizeText`. */
  text: string;
  numbers: ExtractedNumber[];
}

/** What the tools read and is not a number of the text. */
export interface ExtractOptions {
  identifiers: Iterable<string>;
  /** UTC days, `YYYY-MM-DD`. */
  dates: Iterable<string>;
}

const WORD_CHAR = `[\\p{L}\\p{M}\\p{N}${MASK}]`;
const NOT_AFTER_WORD = `(?<!${WORD_CHAR})`;
const NOT_BEFORE_WORD = `(?!${WORD_CHAR})`;

const MONTHS = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

const MULTIPLIERS: Readonly<Record<string, number>> = {
  mil: 1e3,
  milhão: 1e6,
  milhões: 1e6,
  thousand: 1e3,
  million: 1e6,
};

// ---- Grammar of a readable numeral. Whatever does not fit it has no reading. ----

/** What may touch a numeral, or its sign or currency, on the left. */
const OPENING = /[ \n(["'“‘«:=]/u;
/** What may come before it once spaces are skipped. */
const BEFORE_SPACE = new RegExp(`[\\p{L}${MASK}.,;:!?=()[\\]"'“”‘’«»\\n]`, 'u');
/** What may end it: punctuation that closes, or the dash of a range such as `1%–2%`. */
const CLOSING = /^(?:$|[ \n]|[.,;:!?)\]"'”’»]+(?=[ \n]|$)|[-–](?=\d))/u;

const PERCENT = `%|\\(%\\)|(?:por ?cento|per ?cent|pct)${NOT_BEFORE_WORD}`;
const POINTS = `(?:p\\. ?p\\.?|pp|\\(p\\.p\\.\\)|pontos? percentua(?:l|is)|percentage points?)${NOT_BEFORE_WORD}`;
const UNIT = new RegExp(
  `(?: ?(?<multiplier>${Object.keys(MULTIPLIERS).join('|')})${NOT_BEFORE_WORD})?` +
    `(?: ?(?:(?<percent>${PERCENT})|(?<points>${POINTS})))?`,
  'iuy',
);

/** `sign` and `currency` right before the digits. */
const PREFIX = /(?<sign>[-+–])?(?<currency>(?:R\$|US\$|\$|€) ?)?(?<innerSign>[-+–])?$/u;
const DIGITS = /\.?\d+(?:[.,]\d+)*(?:[eE]-\d+)?/gu;

const COUNTED = 'usuári[oa]s?|participantes?|visitantes?|clientes?|users?|visitors?|participants?';
/**
 * Words that may follow a numeral without `%` or `p.p.`. Any other may be a unit (`15.010
 * trilhões`, `0,12 pontos`), so it makes the numeral unreadable.
 */
const NEXT_WORD = new RegExp(
  `^ (?:${[
    COUNTED,
    'planejad[oa]s?|planned|do|da|vai|é|inclui',
    'e|ou|a|até|ao|à|na|no|nas|nos|em|com|sem|contra|para|que|mas|porém|enquanto|quando|não|como',
    'é|são|era|eram|foi|foram|está|estão|fica|ficou|sobre|entre',
    'and|or|to|in|on|at|with|without|vs|versus|against|for|from|but|while|when|not|as',
    'is|are|was|were|than|between',
    'por (?:usuári[oa]|variante|grupo|cliente)|per (?:user|variant|group|customer)',
    MASK,
  ].join('|')})${NOT_BEFORE_WORD.replace(MASK, '')}`,
  'iu',
);
/** After a multiplier: `1,2 milhão de usuários`. */
const COUNT_OF = new RegExp(`^ (?:de |of )?(?:${COUNTED})${NOT_BEFORE_WORD}`, 'iu');
/** After `%` or `p.p.` the unit is known; only another short unit could still change it. */
const SHORT_WORD = /^ (?:\p{L}{1,3})(?![\p{L}\p{M}])/u;
const SHORT_WORD_ALLOWED =
  /^ (?:o|os|as|um|uma|de|do|da|dos|das|por|mais|se|já|the|of|up|by|due|per|IC|CI)(?![\p{L}\p{M}])/iu;
/** `0,12 em pontos`. */
const UNIT_AFTER = /^ (?:em|in) (?:pontos?|points?)(?![\p{L}\p{M}])/iu;
/**
 * A rate, up to three words after the numeral: `12% ao dia`, `15.010 usuários/dia`, `12% mensais`.
 * No tool reads a rate over time.
 */
const RATE = new RegExp(
  '^(?: \\p{L}+){0,3}?(?:' +
    [
      ' ?/ ?\\p{L}+',
      ' (?:ao|à|a|por|per|a cada|cada|each|every|an?) (?:dia|semana|quinzena|m[êe]s|bimestre|trimestre|' +
        'semestre|ano|hora|minuto|day|week|month|quarter|year|hour|minute)',
      ' (?:di[áa]ri[oa]|hor[áa]ri[oa])s?',
      ' (?:semana|quinzena|mensa|bimestra|trimestra|semestra|anua)(?:l|is|lmente)',
      ' (?:daily|hourly|weekly|monthly|quarterly|yearly|annual(?:ly)?|diariamente)',
    ].join('|') +
    ')(?![\\p{L}\\p{M}])',
  'iu',
);
/** A unit in parentheses, such as `15.010 (k)`. */
const SHORT_PARENTHESES = /^ ?[([][^)\]]{0,3}[)\]]/u;
/** A currency code or `cada` before a numeral changes what it says. */
const WORD_BEFORE = /(?<![\p{L}\p{M}])(?:(?!SRM|MDE)\p{Lu}{3}|[Cc]ada|[Ee]very) $/u;

interface Numeral {
  digits: string;
  decimals: number;
}

/** The ways to read digits with separators; none when the grouping makes no sense (`1.2.3`). */
function readSeparators(text: string): Numeral[] {
  const separators = text.replace(/\d/g, '');
  const parts = text.split(/[.,]/);
  const digits = parts.join('');
  const last = parts.at(-1) ?? '';
  const integer: Numeral = { digits, decimals: 0 };
  const decimal: Numeral = { digits, decimals: last.length };
  const grouped = (groups: string[]) =>
    /^[1-9]\d{0,2}$/.test(groups[0] ?? '') && groups.slice(1).every((group) => group.length === 3);

  if (separators.length === 0) return [integer];
  if (separators.length === 1) return grouped(parts) ? [integer, decimal] : [decimal];
  const allEqual = new Set(separators).size === 1;
  if (allEqual) return grouped(parts) ? [integer] : [];
  // Two kinds of separator: only the last one may be the decimal separator.
  const thousands = new Set(separators.slice(0, -1));
  const valid =
    thousands.size === 1 && !thousands.has(separators.slice(-1)) && grouped(parts.slice(0, -1));
  return valid ? [decimal] : [];
}

function toReading({ digits, decimals }: Numeral, scale: number, exponent: number): NumberReading {
  // Built as text, so `12.3` is the nearest double and not a product of rounded factors.
  const power = exponent - decimals;
  return {
    value: Number(`${digits}e${String(power)}`) * scale,
    decimals: Math.max(0, -power),
    step: Number(`1e${String(power)}`) * scale,
  };
}

/** Whether what touches the numeral on the left leaves it as written. */
function opensWell(text: string, start: number, hasSign: boolean): boolean {
  const touching = text[start - 1];
  if (touching === undefined) return true;
  // The second end of a range: the dash is not a sign, so `readNumeral` left it outside.
  if (/[-–]/.test(touching)) return !hasSign && /[\d%.]/.test(text[start - 2] ?? '');
  if (!OPENING.test(touching)) return false;
  if (touching !== ' ') return true;
  const before = text.slice(Math.max(0, start - 8), start);
  return BEFORE_SPACE.test(text[start - 2] ?? '\n') && !WORD_BEFORE.test(before);
}

/** Whether what follows the numeral leaves it as written. */
function closesWell(rest: string, unit: WrittenUnit, multiplied: boolean): boolean {
  if (!CLOSING.test(rest) || SHORT_PARENTHESES.test(rest)) return false;
  if (UNIT_AFTER.test(rest) || RATE.test(rest)) return false;
  if (!/^ \S/.test(rest)) return true;
  if (/^ [([]/.test(rest)) return true;
  // Punctuation and symbols after a space: a dash, an operator, a second unit.
  if (!new RegExp(`^ [\\p{L}${MASK}=]`, 'u').test(rest)) return false;
  if (rest.startsWith(' =')) return true;
  if (unit === 'percent' || unit === 'points') {
    return !SHORT_WORD.test(rest) || NEXT_WORD.test(rest) || SHORT_WORD_ALLOWED.test(rest);
  }
  return NEXT_WORD.test(rest) || (multiplied && COUNT_OF.test(rest));
}

function readNumeral(text: string, match: RegExpExecArray): ExtractedNumber {
  const digits = match[0];
  const from = Math.max(0, match.index - 8);
  const prefix = PREFIX.exec(text.slice(from, match.index));
  let { sign, innerSign } = prefix?.groups ?? {};
  const currency = prefix?.groups?.currency;
  let start = match.index - (prefix?.[0].length ?? 0);
  // `10-20` and `1%–2%` are ranges: the dash belongs to neither number.
  if (sign !== undefined && sign !== '+' && /[\d%.]/.test(text[start - 1] ?? '')) {
    start += 1;
    sign = undefined;
  }
  if (currency === undefined) innerSign = undefined;

  UNIT.lastIndex = match.index + digits.length;
  const suffix = UNIT.exec(text);
  const end = match.index + digits.length + (suffix?.[0].length ?? 0);
  const { multiplier, percent, points } = suffix?.groups ?? {};
  const unit: WrittenUnit =
    percent !== undefined
      ? 'percent'
      : points !== undefined
        ? 'points'
        : currency === undefined
          ? 'none'
          : 'currency';

  const [mantissa = '', exponent] = digits.split(/[eE]/);
  const numerals = mantissa.startsWith('.')
    ? /^\.\d+$/.test(mantissa)
      ? [{ digits: mantissa.slice(1), decimals: mantissa.length - 1 }]
      : []
    : readSeparators(mantissa);
  const readable =
    opensWell(text, start, sign !== undefined) &&
    // Metrics have no currency of their own; every price of the store is in reais.
    (currency === undefined || currency.startsWith('R$')) &&
    closesWell(text.slice(end, end + 40), unit, multiplier !== undefined) &&
    !(sign !== undefined && innerSign !== undefined) &&
    // One unit at a time, and scientific notation only for small bare numbers (p-values).
    !(currency !== undefined && (percent !== undefined || points !== undefined)) &&
    !(multiplier !== undefined && (percent !== undefined || points !== undefined)) &&
    !(exponent !== undefined && (unit !== 'none' || multiplier !== undefined));
  // `15.010 mil` is fifteen million, not 15,01 thousand: a multiple keeps the grouped reading.
  const kept = multiplier === undefined ? numerals : numerals.slice(0, 1);
  const scale = MULTIPLIERS[(multiplier ?? '').toLowerCase()] ?? 1;
  const written = sign ?? innerSign;
  return {
    text: text.slice(start, end),
    start,
    end,
    unit,
    sign: written === undefined ? null : written === '+' ? '+' : '-',
    readings: readable
      ? kept.map((numeral) => toReading(numeral, scale, Number(exponent ?? 0)))
      : [],
  };
}

/** `0,55 a 1,93 p.p.`, `entre 0,55 e 1,93 p.p.`: the unit of the end is also the one of the start. */
function shareRangeUnit(text: string, numbers: readonly ExtractedNumber[]): ExtractedNumber[] {
  return numbers.map((number, index) => {
    const end = numbers[index + 1];
    if (number.unit !== 'none' || (end?.unit !== 'percent' && end?.unit !== 'points'))
      return number;
    const between = text.slice(number.end, end.start);
    const isRange =
      /^ (?:a|até|to) $/u.test(between) ||
      (/^ (?:e|and) $/u.test(between) && /(?:entre|between) $/iu.test(text.slice(0, number.start)));
    return isRange ? { ...number, unit: end.unit } : number;
  });
}

const escapeRegExp = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

const mask = (text: string, start: number, end: number): string =>
  text.slice(0, start) + MASK.repeat(end - start) + text.slice(end);

const maskMatches = (text: string, pattern: RegExp): string =>
  text.replace(pattern, (match) => MASK.repeat(match.length));

/** `v2`, `checkout-v2`, `ranker_v1.2`: one token that starts with a letter. */
const KEY_SHAPE = /^\p{L}[\p{L}\p{N}]*(?:[-.][\p{L}\p{N}]+)*$/u;
/** `Retention 7 days`, `D7 retention`: digits only inside a key or in a period of time. */
const NAME_NUMBER =
  /(?<![\p{L}\p{N}])\d+(?: (?:days?|dias?|hours?|horas?|weeks?|semanas?))(?!\p{L})/giu;

/**
 * Whether an identifier with digits is safe to hide. Editors choose these names: one that reads
 * as a number with a unit (`10x`, `queda de 50%`) would hide that claim anywhere in the text.
 */
function canHide(name: string): boolean {
  // `x10` is a multiple.
  if (/^x\d+$/i.test(name)) return false;
  if (KEY_SHAPE.test(name)) return true;
  const rest = name.replace(NAME_NUMBER, ' ');
  return (
    /^\p{L}/u.test(name) &&
    /^[\p{L}\p{N} .-]+$/u.test(rest) &&
    rest.split(' ').every((token) => !/\d/.test(token) || KEY_SHAPE.test(token)) &&
    findNumberWords(rest).length === 0
  );
}

/** Hides the identifiers read by the tools. */
function maskIdentifiers(text: string, identifiers: Iterable<string>): string {
  const names = [...identifiers]
    .map(normalizeText)
    .filter((name) => /\d/.test(name) && canHide(name))
    // The longest first, so `v2` does not break `v2-large`.
    .sort((left, right) => right.length - left.length);
  if (names.length === 0) return text;
  return maskMatches(
    text,
    new RegExp(
      `${NOT_AFTER_WORD}(?:${names.map(escapeRegExp).join('|')})${NOT_BEFORE_WORD}`,
      'giu',
    ),
  );
}

/**
 * Hides the days read by the tools, written as `2026-12-01`, `01/12/2026`, `1 de dezembro` or
 * `1 de dezembro de 2026`. `1/12` is not accepted: it could be a fraction.
 */
function maskDates(text: string, dates: Iterable<string>): string {
  let masked = text;
  for (const date of dates) {
    const [year = '', month = '', day = ''] = date.split('-');
    const short = (part: string) => `0?${String(Number(part))}`;
    const monthName = MONTHS[Number(month) - 1] ?? '';
    masked = maskMatches(
      masked,
      new RegExp(
        `(?<!${WORD_CHAR}|[-+/.,$€])(?:${[
          escapeRegExp(date),
          `${short(day)}/${short(month)}/${year}`,
          `${short(day)}º? de ${monthName}(?: de ${year})?`,
        ].join('|')})${NOT_BEFORE_WORD}(?![-/]\\d)`,
        'giu',
      ),
    );
  }
  return masked;
}

/**
 * Signs that say something about a number and were not read with one: a unit apart from its
 * numeral, a currency, digits of other scripts, `½`, and letters that only look Latin.
 */
const LEFTOVER =
  /[%‰‱]|\p{Sc}|\p{N}+|(?<![\p{L}\p{M}])p\. ?p(?![\p{L}\p{M}])\.?|(?![αβΔδμσ])[^\P{L}\p{Script=Latin}]+/giu;

/** `XII usuários`: two letters or more before any word, one only before something counted. */
const ROMAN = new RegExp(
  `(?<!${WORD_CHAR})(?:(?!(?:CI|IC) )[IVXLCDM]{2,}(?= \\p{Ll})|[IVXLCDM](?= (?:${COUNTED})${NOT_BEFORE_WORD}))`,
  'gu',
);

/**
 * Every number of a generated text, in order (AC-2.2). Pure. It works by allowlist: a numeral is
 * read only in a known form, with a known unit and between known neighbours. Any other digit,
 * unit or quantity in words is extracted without readings, which the verifier rejects.
 */
export function extractNumbers(text: string, options: ExtractOptions): Extraction {
  const normalized = normalizeText(text);
  let rest = maskDates(maskIdentifiers(normalized, options.identifiers), options.dates);
  const numbers = shareRangeUnit(
    rest,
    [...rest.matchAll(DIGITS)].map((match) => readNumeral(rest, match)),
  );
  const unreadable = ({ start, end }: { start: number; end: number }): ExtractedNumber => ({
    text: normalized.slice(start, end),
    start,
    end,
    unit: 'none',
    sign: null,
    readings: [],
  });
  const add = (spans: { start: number; end: number }[]): void => {
    numbers.push(...spans.map(unreadable));
  };

  for (const { start, end } of numbers) rest = mask(rest, start, end);
  add(
    [...rest.matchAll(LEFTOVER)].map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
    })),
  );
  add(
    [...rest.matchAll(ROMAN)].map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
    })),
  );
  add(findNumberWords(rest));
  return { text: normalized, numbers: numbers.sort((left, right) => left.start - right.start) };
}
