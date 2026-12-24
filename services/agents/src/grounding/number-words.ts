import { foldWord, MASK } from './normalize.js';

const words = (list: string): ReadonlySet<string> => new Set(list.trim().split(/\s+/));

/** Counts a text may state in words, only before one of `COUNTED_NOUNS` (plan D8). */
const SMALL_COUNTS = words(`
  dois duas tres quatro cinco seis sete oito nove dez
  two three four five six seven eight nine ten`);
const COUNTED_NOUNS = words(`
  variantes metricas experimentos grupos ambientes analises versoes modelos hipoteses
  variants metrics experiments groups environments analyses versions models hypotheses`);

/** `um` and `one` are also articles: they are a number only in the contexts below. */
const ONES = words('um uma one');
const ONE_IS_A_NUMBER_BEFORE = words(`
  ponto pontos point points virgula por per out
  usuario usuaria sessao pedido cliente pessoa visitante evento
  user session order customer person visitor event`);

/** Words that always state a quantity. */
const OTHER_QUANTITIES = words(`
  zero zeros onze doze treze quatorze catorze quinze dezesseis dezasseis dezessete dezassete
  dezoito dezenove dezanove vinte trinta quarenta cinquenta sessenta setenta oitenta noventa
  cem cento centos virgula
  eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen
  twenty thirty forty fourty fifty sixty seventy eighty ninety
  twice thrice fold bps bp pct pp porcento percent percentage porcentagem percentagem
  percentual percentuais percentile percentil`);

const QUANTITY_STEMS = new RegExp(
  `^(?:${[
    'mil|milhar(?:es)?|(?:mi|bi|tri|quatri|quadri)lh?(?:ao|oes|hao|hoes)|centenas?|dezenas?|duzias?',
    '(?:duz|trez|quatroc|quinh|seisc|setec|oitoc|novec)ent[oa]s|vintenas?|quinzenas?',
    '(?:hundred|thousand|(?:m|b|tr|quadr)illion|dozen)(?:s|ths?)?',
    'pares|pairs?|couples?|punhados?|handfuls?|metades?|half|halves|halv(?:ed|ing)|mei[oa]s?',
    'dobr(?:o|os|a|am|e|ou|ar|ara|aram|ava|ando|ad[oa]s?)|redobr\\p{L}*|dupl(?:[oa]s?|ic\\p{L}*)',
    '(?:tr|quadr|quintr?|sextr?|setr?|octr?|decr?|centr?|mult)[iu]pl\\p{L}*|doubl\\p{L}*',
    '(?:two|three|four|five|six|seven|eight|nine|ten|hundred)fold',
    'terc[oa]s?|quart[oa]s?|quint[oa]s?|sext[oa]s?|setim[oa]s?|oitav[oa]s?|non[oa]s?|decim[oa]s?',
    '(?:cent|mil)esim[oa]s?|avos',
    'thirds?|quarters?|fourths?|fifths?|sixths?|sevenths?|eighths?|ninths?|tenths?',
  ].join('|')})$`,
  'u',
);

const TIMES = words('vezes times');
const VAGUE_TIMES = words('as algumas muitas varias poucas outras some many several other all at');
const INCLUDES = words('inclui incluem contem cruza exclui includes include contains crosses');
const EVERY = words('cada every');

interface Word {
  text: string;
  folded: string;
  start: number;
  end: number;
}

/**
 * Quantities written in words, as positions in a text whose numerals are already masked. Only a
 * small count before a known noun, and the article `um`, are accepted: everything else is there
 * to be rejected, because it cannot be compared with a stored value (AC-2.5).
 */
export function findNumberWords(text: string): { start: number; end: number }[] {
  const found: Word[] = [...text.matchAll(/\p{L}[\p{L}\p{M}]*/gu)].map((match) => ({
    text: match[0],
    folded: foldWord(match[0]),
    start: match.index,
    end: match.index + match[0].length,
  }));

  const isQuantity = (index: number): boolean => {
    const word = found[index]?.folded ?? '';
    const next = found[index + 1]?.folded ?? '';
    const afterNext = found[index + 2]?.folded ?? '';
    const previous = found[index - 1]?.folded ?? '';
    const gap = text.slice(found[index]?.end ?? 0, found[index + 1]?.start ?? text.length);

    // `o intervalo inclui o zero` names a point of the scale, not a value read.
    if (word === 'zero') {
      const verb = ['o', 'a', 'the'].includes(previous) ? found[index - 2]?.folded : previous;
      return !INCLUDES.has(verb ?? '');
    }
    if (SMALL_COUNTS.has(word)) return !(COUNTED_NOUNS.has(next) && gap === ' ');
    if (ONES.has(word)) {
      return (
        ONE_IS_A_NUMBER_BEFORE.has(next) ||
        // `um em cada ...`, `one in every ...`, and the same before a numeral.
        EVERY.has(afterNext) ||
        (next === 'in' && gap === ' ') ||
        new RegExp(`^ (?:em|a|para|in|to) ${MASK}`, 'u').test(text.slice(found[index]?.end ?? 0)) ||
        // `12 e um`.
        new RegExp(`${MASK} (?:e|and) $`, 'u').test(
          text.slice(Math.max(0, (found[index]?.start ?? 0) - 8), found[index]?.start),
        )
      );
    }
    // `por meio de` and `em meio a` are not halves.
    if (word === 'meio' && (previous === 'por' || previous === 'em')) {
      return !/^(?:d[eoa]s?|ao?s?)$/.test(next);
    }
    // `um par de usuários`, `uma ordem de grandeza`; `a par de` and `em ordem de` are not counts.
    if (word === 'par') return ONES.has(previous);
    if (word === 'ordem' || word === 'ordens') return next === 'de' && afterNext === 'grandeza';
    if (word === 'orders' || word === 'order') return next === 'of' && afterNext === 'magnitude';
    if (TIMES.has(word)) return !VAGUE_TIMES.has(previous);
    if ((word === 'parte' || word === 'partes') && previous.startsWith('terc')) return true;
    if ((word === 'base' || word === 'basis') && /^p(?:onto|oint)/.test(previous + next)) {
      return true;
    }
    return OTHER_QUANTITIES.has(word) || QUANTITY_STEMS.test(word);
  };

  // Neighbours joined into one quantity, so `doze vírgula três` is one problem and not three.
  const spans: { start: number; end: number }[] = [];
  for (const [index, word] of found.entries()) {
    if (!isQuantity(index)) continue;
    const last = spans.at(-1);
    if (
      last !== undefined &&
      /^[ -](?:(?:e|and|por|ponto|point) )?$/.test(text.slice(last.end, word.start))
    ) {
      last.end = word.end;
    } else {
      spans.push({ start: word.start, end: word.end });
    }
  }
  return spans;
}
