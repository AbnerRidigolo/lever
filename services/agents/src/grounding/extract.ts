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
  /** The number as written, with sign and unit. */
  text: string;
  /** Position in the text, normalized to NFC. */
  start: number;
  end: number;
  unit: WrittenUnit;
  sign: '-' | '+' | null;
  /**
   * Two readings when the separator is ambiguous (`1.234`); one is enough to check. None when
   * the number cannot be checked at all: fractions, multiples and numbers in words (AC-2.5).
   */
  readings: readonly NumberReading[];
}

/** What the tools read and is not a number of the text. */
export interface ExtractOptions {
  identifiers: Iterable<string>;
  /** UTC days, `YYYY-MM-DD`. */
  dates: Iterable<string>;
}

/** Stands for text already explained; counts as part of a word. */
const MASK = '\uFFFC';
const WORD_CHAR = `[\\p{L}\\p{N}${MASK}]`;
const NOT_AFTER_WORD = `(?<!${WORD_CHAR})`;
const NOT_BEFORE_WORD = `(?!${WORD_CHAR})`;
const SPACE = '[ \\t\\u00A0\\u202F]*';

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
  bilhão: 1e9,
  bilhões: 1e9,
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
};

const PERCENT = `%|(?:por cento|percent)${NOT_BEFORE_WORD}`;
const POINTS = `(?:p\\.${SPACE}p\\.?|pp|pontos? percentua(?:l|is)|percentage points?)${NOT_BEFORE_WORD}`;
/** After a numeral: a multiple, a fraction or a unit no stored value uses. */
const UNVERIFIABLE_SUFFIX = `(?:x|×|vezes|times)${NOT_BEFORE_WORD}|‰|/${SPACE}\\d+`;

const NUMERAL = new RegExp(
  [
    // A sign counts only when it touches the number and does not follow a word or a percentage,
    // so `10-20` and `1%–2%` are ranges.
    `(?:(?<!${WORD_CHAR}|[%)])(?<sign>[-+\\u2010-\\u2013\\u2212]))?`,
    `(?<currency>(?:R\\$|US\\$|\\$|€)${SPACE})?`,
    `(?<innerSign>(?<=[$€][ \\t\\u00A0\\u202F]*)[-+\\u2010-\\u2013\\u2212])?`,
    `(?<bare>(?<!${WORD_CHAR})[.,])?`,
    '(?<digits>\\d+(?:[.,]\\d+)*)',
    '(?:[eE](?<exponent>[-+\\u2212]?\\d+))?',
    `(?:${SPACE}(?<multiplier>${Object.keys(MULTIPLIERS).join('|')})${NOT_BEFORE_WORD})?`,
    `(?:${SPACE}(?:(?<unverifiable>${UNVERIFIABLE_SUFFIX})|(?<percent>${PERCENT})|(?<points>${POINTS})))?`,
  ].join(''),
  'giu',
);

const NUMBER_WORD = `(?:${[
  'zero|meio|meia|uma?|dois|duas|três|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze',
  'quatorze|catorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte|trinta|quarenta|cinquenta',
  'sessenta|setenta|oitenta|noventa',
  'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty',
].join('|')})`;
/** Words that make any quantity a real number of the text, alone or after other words. */
const SCALE_WORD = `(?:${[
  'cem|cento|duzent[oa]s|trezent[oa]s|quatrocent[oa]s|quinhent[oa]s|seiscent[oa]s|setecent[oa]s',
  'oitocent[oa]s|novecent[oa]s|mil|milhão|milhões|bilhão|bilhões|milhar(?:es)?|centenas?',
  'dezenas?|dúzias?|hundreds?|thousands?|millions?|billions?',
].join('|')})`;
const ANY_WORD = `(?:${NUMBER_WORD}|${SCALE_WORD})`;
const WORD_CHAIN = `${ANY_WORD}(?:\\s+(?:(?:e|vírgula|ponto|and|point)\\s+)?${ANY_WORD})*`;
const FRACTION_WORD =
  '(?:terços?|quartos?|quintos?|sextos?|sétimos?|oitavos?|nonos?|décimos?|centésimos?|milésimos?|thirds?|quarters?|fifths?|tenths?)';
const MULTIPLE_WORD = `(?:${[
  'metades?|dobro|triplo|quádruplo|quíntuplo|décuplo|terços?',
  '(?:dobr|duplic|triplic|quadruplic)(?:a|am|ou|aram|ar|ando|ad[oa]s?)',
  'half|halves|halved|twice|thrice|doubled?|doubles|tripled?|triples',
].join('|')})`;

/** Numbers in words that a reader would take as data; `duas variantes` is not one (plan D8). */
const SPELLED = new RegExp(
  `${NOT_AFTER_WORD}(?:${[
    `${WORD_CHAIN}\\s+(?:${FRACTION_WORD}|vezes|times|por cento|percent|pontos?\\s+percentua(?:l|is)|percentage\\s+points?|p\\.\\s?p\\.?|pp)`,
    `${WORD_CHAIN}\\s*%`,
    `(?:${NUMBER_WORD}\\s+(?:(?:e|vírgula|ponto|and|point)\\s+)?)*${SCALE_WORD}`,
    MULTIPLE_WORD,
  ].join('|')})${NOT_BEFORE_WORD}`,
  'giu',
);

/** Digits of other scripts, superscripts and signs such as `½`. */
const OTHER_NUMERAL = /(?![0-9])\p{N}+/gu;

const escapeRegExp = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

const maskMatches = (text: string, pattern: RegExp): string =>
  text.replace(pattern, (match) => MASK.repeat(match.length));

/** Hides the identifiers read by the tools. One without letters could be any number: kept. */
function maskIdentifiers(text: string, identifiers: Iterable<string>): string {
  const names = [...identifiers]
    .map((identifier) => identifier.normalize('NFC').trim())
    .filter((identifier) => /\d/.test(identifier) && /\p{L}/u.test(identifier))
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
        `${NOT_AFTER_WORD}(?:${[
          escapeRegExp(date),
          `${short(day)}/${short(month)}/${year}`,
          `${short(day)}º?\\s+de\\s+${monthName}(?:\\s+de\\s+${year})?`,
        ].join('|')})${NOT_BEFORE_WORD}(?!/\\d)`,
        'giu',
      ),
    );
  }
  return masked;
}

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

function readSign(sign: string | undefined): ExtractedNumber['sign'] {
  if (sign === undefined) return null;
  return sign === '+' ? '+' : '-';
}

function readUnit(groups: Record<string, string | undefined>): WrittenUnit {
  if (groups.percent !== undefined) return 'percent';
  if (groups.points !== undefined) return 'points';
  return groups.currency === undefined ? 'none' : 'currency';
}

function readNumeral(match: RegExpExecArray): ExtractedNumber {
  const groups: Record<string, string | undefined> = match.groups ?? {};
  const digits = groups.digits ?? '';
  const exponent = Number((groups.exponent ?? '0').replace('\u2212', '-'));
  const scale = MULTIPLIERS[(groups.multiplier ?? '').toLowerCase()] ?? 1;
  const numerals: Numeral[] =
    groups.bare === undefined
      ? readSeparators(digits)
      : /^\d+$/.test(digits)
        ? [{ digits, decimals: digits.length }]
        : [];
  return {
    text: match[0],
    start: match.index,
    end: match.index + match[0].length,
    unit: readUnit(groups),
    sign: readSign(groups.sign ?? groups.innerSign),
    readings:
      groups.unverifiable === undefined
        ? numerals.map((numeral) => toReading(numeral, scale, exponent))
        : [],
  };
}

const unverifiable = (match: RegExpExecArray): ExtractedNumber => ({
  text: match[0],
  start: match.index,
  end: match.index + match[0].length,
  unit: 'none',
  sign: null,
  readings: [],
});

/**
 * Every number of a generated text, in order (AC-2.2). Pure. Digits are always extracted, even
 * inside an unknown word (`p95`); only identifiers and dates read by the tools are exempt.
 */
export function extractNumbers(text: string, options: ExtractOptions): ExtractedNumber[] {
  const normalized = text.normalize('NFC');
  let rest = maskDates(maskIdentifiers(normalized, options.identifiers), options.dates);
  const numbers: ExtractedNumber[] = [];
  const collect = (pattern: RegExp, read: (match: RegExpExecArray) => ExtractedNumber): void => {
    for (const match of rest.matchAll(pattern)) numbers.push(read(match));
    rest = maskMatches(rest, pattern);
  };
  collect(NUMERAL, readNumeral);
  collect(OTHER_NUMERAL, unverifiable);
  collect(SPELLED, unverifiable);
  return numbers.sort((left, right) => left.start - right.start);
}
