import type { ReadLedger, ReadValue } from '../tools/ledger.js';
import type { ExtractedNumber } from './extract.js';
import { foldWord } from './normalize.js';

const list = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));
const wordPattern = (alternatives: readonly string[]): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}])`, 'gu');

/**
 * Words of decrease or loss, without accents. A blocklist, so it is never the only defence: an
 * effect without a sign also needs a cue that governs it (see `isGoverned`).
 */
const DECREASE = wordPattern([
  '(?:qued|perd|recu|redu[cz]|diminu|decr[ea]sc|decresc|decai|encolh|despenc|desab)\\p{L}*',
  '(?:contrai|contracao|contracoes|retra[ic]|regred|regress|afund|tomb|derret|encurt)\\p{L}*',
  '(?:prejudic|prejuizo|desvantag|deficit|deterior|enfraquec|mingu|elimin|desfavor|advers)\\p{L}*',
  '(?:derrub|corro|arruin|destru|compromet)\\p{L}*|cort(?:ou|a|es?|ar|aram)',
  'ca(?:i|iu|em|iram|ir|indo|ia|iam|id[oa]s?)|desc(?:e|em|eu|er|eram|ia|iam|endo|id[oa]s?)',
  'baix(?:a|as|ou|am|aram|ar|ando)|(?<!(?:pelo|ao) )menos|menor(?:es)?|inferior(?:es)?',
  'para baixo|downwards?|abaixo|aquem|atras|negativ[oa]s?|pior(?:es|a|ou|aram|ar)?|frac[oa]s?',
  '(?:decreas|declin|dropp|reduc|shr[aiu]nk|plung|plumm|tumbl|slump|contract|dimin|dwindl)\\p{L}*',
  'drops?|f[ae]ll(?:s|en|ing)?|lower(?:s|ed|ing)?|(?<!at )less|fewer|down|below|under|negative',
  'los(?:s|ses|t|e|es|ing)|s[aiu]nk(?:s|ing)?|slid(?:e|es|ing)?|slipp?(?:s|ed|ing)?|dip(?:s|ped)?',
  'worse|worsened|minus|behind|hurt|harm(?:s|ed)?',
]);

/** Words of increase. An allowlist: `venceu` and `melhorou` do not say which way a value moved. */
const INCREASE = wordPattern([
  '(?:aument|cresc|acresc|avanc|increas|climb|soar)\\p{L}*|elev(?:ou|a|ar|aram|acao)',
  'sub(?:iu|ir|iram|indo|ia|iam|e|id[oa]s?)|sobe|sobem|altas?|maior(?:es)?|superior(?:es)?',
  'ganhos?|acima|a mais|positiv[oa]s?|r[io]s(?:e|es|en|ing)|gr(?:ew|ow|ows|own|owth|owing)',
  'super(?:ou|a|ar|aram)|gains?|gained|up|above|higher|positive|lift|uplift',
]);

/** Nouns that introduce an effect without saying its direction. */
const NEUTRAL = wordPattern([
  'efeitos?|variac(?:ao|oes)|vari(?:ou|a|aram)|diferencas?|impactos?|mudancas?|delta',
  'effects?|variations?|differences?|impacts?|changes?|changed',
]);

/** Names of the ends of an interval; they introduce only the fields of an interval. */
const INTERVAL = wordPattern(['intervalos?|limites?|extremos?|ic|ci|interval|bounds?|limits?']);

/** Right before a word: it denies it. `não só caiu` does not. */
const NEGATED = new RegExp(
  '(?<!\\p{L})(?:' +
    [
      '(?:nao|nem|sem|nunca|nenhum|nenhuma|no|not|without|never)(?: (?:houve|ha|teve|tem|se|foi|e|ter|haver|did|any|a|o|as|os|um|uma|qualquer|nenhum|nenhuma|observou|mostrou|indica|indicou)){0,3}',
      // `nenhuma métrica de proteção piorou`.
      'nenhuma?(?: (?:das|outra|metricas?|variantes?|de|protecao|guarda|secundarias?)){1,4}',
      '(?:deix(?:ou|a|aram) de|par(?:ou|aram) de|falh(?:ou|aram) em|evit(?:ou|a|aram)(?: (?:a|o|uma?))?)',
    ].join('|') +
    ') $',
  'u',
);
/** `limite inferior` is a name and not a decrease. */
const BOUND_NAME = /(?:limites?|extremos?|bounds?|limits?) (?:(?:superior|upper) (?:e|and) )?$/u;
/** A comparison: a decrease only for a value that moves, not for a threshold. */
const COMPARISON = /^(?:abaixo|below|menor(?:es)?|inferior(?:es)?|lower|less|under)$/u;
const THRESHOLD =
  '(?:alfa|alpha|nivel de significancia|significance level|limiar|threshold|poder|power)';
const P_NAME = '(?:p|p[- ]valor|valor[- ]p|p[- ]value|p[- ]valores|valores[- ]p)';
/** From a p-value or a threshold to the comparison: only its number and linking words. */
const THRESHOLD_BEFORE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${P_NAME}|${THRESHOLD})(?![\\p{L}\\p{N}])(?:[^\\p{L}]|(?<!\\p{L})(?:ajustados?|adjusted|brutos?|e|esta|fica|ficou|foi|sao|bem|muito|is|do|da|de|receita|conversao|taxa|erro|srm|teste|r(?=\\$))(?!\\p{L}))*$`,
  'u',
);
const THRESHOLD_AFTER = new RegExp(
  `^ (?:do que|que|than|of|the|a|ao|do|de|o)(?: (?:o|the))? ${THRESHOLD}(?!\\p{L})`,
  'u',
);

/** Lower case without accents, keeping every position. */
export function foldText(text: string): string {
  return text.replace(/\p{Lu}|[^\p{ASCII}]/gu, (char) => {
    const folded = foldWord(char);
    return folded.length === char.length ? folded : char;
  });
}

interface Cue {
  start: number;
  end: number;
}

export interface Clause {
  start: number;
  end: number;
  decreases: readonly Cue[];
  increases: readonly Cue[];
  neutrals: readonly Cue[];
}

/** A full stop ends a sentence only before a capital letter: `aprox. 12%` goes on. */
const SENTENCE_END = /(?<=[.!?…]["'”’»)\]]*)[ \n]+(?=["'“‘«([]*(?!(?:R|US)\$)\p{Lu})/u;
/** Where a sentence may change subject. */
const CLAUSE_END =
  /(?<=[;\n])|(?<=[.!?…]) (?=\p{Ll})| (?=(?:e|mas|porém|enquanto|já|and|but|while|whereas) )/u;

/** Whether a word of decrease says that something went down. */
function isRealDecrease(folded: string, { start, end }: Cue): boolean {
  const word = folded.slice(start, end);
  const before = folded.slice(Math.max(0, start - 100), start);
  if (/^(?:inferior|lower)/.test(word) && BOUND_NAME.test(before)) return false;
  if (word === 'lower' && /^ (?:bound|limit)/.test(folded.slice(end, end + 8))) return false;
  if (!COMPARISON.test(word)) return true;
  return !THRESHOLD_BEFORE.test(before) && !THRESHOLD_AFTER.test(folded.slice(end, end + 40));
}

function cuesOf(folded: string, from: number, to: number): Omit<Clause, 'start' | 'end'> {
  const part = folded.slice(from, to);
  const find = (pattern: RegExp): Cue[] =>
    [...part.matchAll(pattern)]
      .map(({ 0: word, index }) => ({ start: from + index, end: from + index + word.length }))
      .filter(({ start }) => !NEGATED.test(folded.slice(Math.max(0, start - 40), start)));
  return {
    decreases: find(DECREASE).filter((cue) => isRealDecrease(folded, cue)),
    increases: find(INCREASE),
    neutrals: find(NEUTRAL),
  };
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

/** The text with what is needed to judge the direction of its numbers. */
export interface DirectionText {
  folded: string;
  clauses: readonly Clause[];
  /** Words of the metrics and variants that the tools read. */
  names: ReadonlySet<string>;
}

/**
 * Splits a text into the clauses that share a direction. Commas, colons and parentheses never
 * separate a number from the verb (`caiu (12%)`, `caiu, no período, 12%`). A conjunction, a
 * semicolon or a line break does, but only when both sides have a number and a cue.
 */
export function readDirections(
  text: string,
  ledger: Pick<ReadLedger, 'identifiers'>,
): DirectionText {
  const folded = foldText(text);
  const clauses: Clause[] = [];
  for (const [sentence, sentenceStart] of cut(text, SENTENCE_END, 0)) {
    let open: Clause | null = null;
    const read = (start: number, end: number): Clause => ({
      start,
      end,
      ...cuesOf(folded, start, end),
    });
    const complete = ({ start, end, decreases, increases, neutrals }: Clause): boolean =>
      /\p{N}/u.test(text.slice(start, end)) &&
      decreases.length + increases.length + neutrals.length > 0;
    for (const [part, start] of cut(sentence, CLAUSE_END, sentenceStart)) {
      const next = read(start, start + part.length);
      if (open === null) open = next;
      else if (complete(open) && complete(next)) {
        clauses.push(open);
        open = next;
      } else open = read(open.start, next.end);
    }
    if (open !== null) clauses.push(open);
  }
  const names = new Set<string>();
  for (const identifier of ledger.identifiers) {
    const name = foldText(identifier.normalize('NFC'));
    names.add(name);
    for (const word of name.split(/[^\p{L}]+/u)) if (word.length > 2) names.add(word);
  }
  return { folded, clauses, names };
}

/** Words that may stand between a cue and its number without changing what it says. */
const LINKS = list(`
  a o as os um uma ao aos de do da dos das em no na nos nas por para e ou entre que se com
  foi vai varia e era ficou fica esta sao seria representa equivale equivalente corresponde isto ou seja
  cerca aproximadamente quase exatamente apenas respeito relacao comparacao sobre contra ate
  estimado estimada observado observada medido medida relativo relativa absoluto absoluta medio
  media pontual total bruto bruta periodo analise ajustado ajustada significativo significativa
  the of in to by an is was at on for with or that and relative absolute estimated about`);
/** What an experiment measures, besides the names that the tools read. */
const NOUNS = list(`
  conversao conversoes taxa taxas receita metrica metricas variante variantes tratamento controle
  usuario usuarios pedido pedidos ticket checkout carrinho compra compras erro erros valor
  primaria secundaria principal experimento teste grupo loja conversion rate revenue metric variant
  treatment control user users order orders error`);

const NUMERIC_TOKEN = /^[-+]?(?:r\$)?[-+]?[\d.,]*\d[\d.,]*%?$/u;
const UNIT_TOKEN = /^(?:%|r\$|p\.p\.?|pp|pontos?|percentua(?:l|is)|ic|ci|percent|p)$/u;

const matchesWhole = (pattern: RegExp, word: string): boolean =>
  [...word.matchAll(pattern)].some((match) => match[0] === word);

/** Whether only known words, other numbers and punctuation stand between a cue and a number. */
function isLinked(between: string, names: ReadonlySet<string>): boolean {
  if (between.length > 200) return false;
  const tokens = between
    .split(/[ \n()[\]:;,"'“”‘’«»=–—]+(?=\D|$)|[ \n()[\]:;"'“”‘’«»=–—]+/u)
    .filter((token) => token !== '' && token !== '.');
  const last = tokens.at(-1) ?? '';
  const previous = tokens.at(-2) ?? '';
  // `subiu para 12%` is a level. After a number, `a` and `até` join the ends of an interval.
  const afterNumber = NUMERIC_TOKEN.test(previous) || UNIT_TOKEN.test(previous);
  if (last === 'para' || last === 'to') return false;
  if (
    (last === 'a' || last === 'ate') &&
    !afterNumber &&
    !/^(?:equival|correspond)/.test(previous)
  ) {
    return false;
  }
  return tokens.every(
    (token) =>
      LINKS.has(token) ||
      NOUNS.has(token) ||
      names.has(token) ||
      NUMERIC_TOKEN.test(token) ||
      UNIT_TOKEN.test(token) ||
      matchesWhole(INCREASE, token) ||
      matchesWhole(NEUTRAL, token) ||
      matchesWhole(DECREASE, token),
  );
}

/** From a number to a cue after it: `12% maior`, `12% a mais`, `12% de aumento`. */
const RIGHT_AFTER = /^ (?:(?:de|of|mais|a) )?$/u;

/** The cue nearest to the number that governs it, if any. */
function isGoverned(
  { folded, names }: DirectionText,
  number: ExtractedNumber,
  cues: readonly Cue[],
): Cue | undefined {
  return (
    cues.find(
      ({ start }) => start >= number.end && RIGHT_AFTER.test(folded.slice(number.end, start)),
    ) ??
    cues.findLast(
      ({ end }) => end <= number.start && isLinked(folded.slice(end, number.start), names),
    )
  );
}

const CONTROL = /(?<![\p{L}\p{N}])(?:controle|control|baseline)(?![\p{L}\p{N}])/gu;
const TREATMENT = /(?<![\p{L}\p{N}])(?:variante|tratamento|variant|treatment)(?![\p{L}\p{N}])/gu;
/** The control as the term of a comparison, and not as who moved. */
const AS_REFERENCE =
  /(?:(?:que|contra|sobre|versus|vs\.?|than|over|against|frente|vs) (?:a |ao |o |the )?|(?:relacao|comparacao|comparad[oa]|respeito|frente|compared) (?:ao |com o |a |to |with )(?:the )?|(?:acima|above|superior|maior|diferente) (?:do |ao |a do |the )?(?:que (?:o |a do )?)?|que [ao] do |diferencas? (?:\p{L}+ )?(?:para|do|ao|com) (?:o )?|\p{N}[%.]*(?: p\.p\.?)? do |entre [^.;]{0,60} e o |super(?:ou|a|ar|aram) o )$/u;

/** `diferença contra a variante`, `, a favor do controle`: anywhere in the clause. */
const AGAINST_VARIANT =
  /(?:contra|against) (?:a |o |the )?(?:variante|tratamento|variant|treatment)|(?:favor (?:do|of)(?: the)?|favorec\p{L}+ o|favou?rs? the) (?:grupo (?:de )?)?(?:controle|control)/u;

/**
 * Whether the sentence is about the control: `o controle subiu 12%` states the opposite of an
 * effect, which is always of the variant over the control.
 */
function isAboutControl(
  { folded }: DirectionText,
  clause: Clause,
  number: ExtractedNumber,
): boolean {
  // Up to the end of the phrase: `12% maior no controle, ...`.
  const rest = /^[^,;:.\n]*/u.exec(folded.slice(number.end, clause.end))?.[0].length ?? 0;
  const text = folded.slice(clause.start, number.end + rest);
  if (AGAINST_VARIANT.test(folded.slice(clause.start, clause.end))) return true;
  const after = number.end - clause.start;
  const mentions = [...text.matchAll(CONTROL)].filter(
    ({ index }) =>
      !AS_REFERENCE.test(text.slice(0, index)) ||
      // `aumento de 12% do controle`; elsewhere, `10% do controle` is only a level.
      (index >= after && /^ do (?:grupo )?$/u.test(text.slice(after, index))),
  );
  const last = mentions.at(-1);
  if (last === undefined) return false;
  const variant = [...text.matchAll(TREATMENT)].findLast(
    ({ index }) => clause.start + index < number.start,
  );
  // After the control, a variant that is the subject takes over: `..., e a variante subiu`.
  return !(
    variant !== undefined &&
    variant.index > last.index &&
    /(?:^|[;,] |(?:para|e|na|mas|enquanto) (?:\p{N}[\d.,%]* na )?|\p{N}%? na )(?:a |o |na )?$/u.test(
      text.slice(0, variant.index),
    )
  );
}

const P_LABEL = new RegExp(
  `(?<![\\p{L}\\p{N}])${P_NAME}(?: (?:ajustado|adjusted|bruto))?(?: do srm| da receita| da conversao)?(?:,| ?=| ?:| de| of| foi| foi de| e| e de| is)? ?\\(?$`,
  'u',
);
/** `IC de 95%`, then only numbers and the words that join the two ends. */
const INTERVAL_LABEL =
  /(?<!\p{L})(?:ic|ci|intervalo|confidence interval)(?: de confianca)?(?:[^\p{L}]|(?<!\p{L})(?:p\.p|pp|a|e|ate|to|and|de|do|da|of|from|vai|varia|entre|between|efeito|taxa|conversao|receita|erro|por|usuario|r(?=\$))(?!\p{L}))*$/u;

/**
 * Whether the number is introduced by its own label (`caiu 1% (p = 0,43; IC −0,34 a 0,30)`), so
 * the verb before it is not about it. The label must agree with the field cited.
 */
function hasOwnLabel(folded: string, number: ExtractedNumber, stored: ReadValue): boolean {
  const before = folded.slice(Math.max(0, number.start - 100), number.start);
  if (stored.unit === 'p_value') return P_LABEL.test(before);
  return isIntervalEnd(stored) && INTERVAL_LABEL.test(before);
}

const isIntervalEnd = ({ field }: ReadValue): boolean => field === 'ciLow' || field === 'ciHigh';
const isEffect = (stored: ReadValue): boolean =>
  stored.field === 'deltaAbs' || stored.field === 'deltaRel' || isIntervalEnd(stored);

/**
 * The sign rule. Plan D8, literally: a word of decrease requires a negative value, whatever the
 * field. So a level (`caiu para 11,2%`) is rejected; allowing it is the author's decision and
 * would go here. Beyond D8, an effect without a sign needs a known cue that governs it: a word of
 * increase or a neutral noun if it is positive, a word of decrease if it is negative.
 */
export function signMatches(
  text: DirectionText,
  number: ExtractedNumber,
  stored: ReadValue,
): boolean {
  const negative = stored.value < 0;
  if (hasOwnLabel(text.folded, number, stored)) return (number.sign === '-') === negative;
  const clause = text.clauses.find(({ end }) => number.start < end);
  if (clause === undefined) return false;

  if (negative) {
    if (number.sign !== null) return number.sign === '-';
    return (
      clause.increases.length === 0 &&
      isGoverned(text, number, clause.decreases) !== undefined &&
      !isAboutControl(text, clause, number)
    );
  }
  if (number.sign === '-' || clause.decreases.length > 0) return false;
  if (!isEffect(stored) || number.sign === '+' || stored.value === 0) return true;
  const bounds = isIntervalEnd(stored)
    ? [...text.folded.slice(clause.start, clause.end).matchAll(INTERVAL)].map(
        ({ 0: word, index }) => ({
          start: clause.start + index,
          end: clause.start + index + word.length,
        }),
      )
    : [];
  const governed = [clause.increases, clause.neutrals, bounds].some(
    (cues) => isGoverned(text, number, cues) !== undefined,
  );
  return governed && !isAboutControl(text, clause, number);
}

/** Every interval of the platform is of 95% (002/AC-6.1), so its name may say so. */
export function isIntervalLevel(
  text: DirectionText,
  { text: written, start, end }: ExtractedNumber,
): boolean {
  if (!/^95 ?%$/.test(written)) return false;
  const before = text.folded.slice(Math.max(0, start - 40), start);
  return (
    /(?<!\p{L})(?:ic|ci|intervalos?(?: de confianca)?|confidence interval)(?: (?:de|a|of|at))? \(?$/u.test(
      before,
    ) || /^ (?:ci|confidence interval)(?!\p{L})/u.test(text.folded.slice(end, end + 24))
  );
}
