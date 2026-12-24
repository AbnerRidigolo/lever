import { ReadLedger, type ValueUnit } from '../src/tools/ledger.js';

/** Synthetic values of an analysis: a variant that converts more and errors a little less. */
export interface CorpusValues {
  conversion: { value: number; deltaAbs: number; deltaRel: number; ciLow: number; ciHigh: number };
  errors: { value: number; deltaAbs: number; deltaRel: number };
  revenue: number;
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A ledger and the citations of everything in it, so a text fails only for what it says. */
export function buildCorpusLedger({ conversion, errors, revenue }: CorpusValues) {
  const ledger = new ReadLedger();
  const citations: Parameters<typeof add>[] = [];
  const add = (
    source: 'experiment_result' | 'srm_check' | 'experiment_plan',
    recordId: string,
    fields: Record<string, { value: number; unit: ValueUnit }>,
  ): void => {
    ledger.recordValues(source, recordId, fields);
    citations.push([source, recordId, fields]);
  };
  const effect = (
    unit: ValueUnit,
    of: { deltaAbs: number; deltaRel: number; ciLow: number; ciHigh: number },
  ) => ({
    deltaAbs: { value: of.deltaAbs, unit },
    deltaRel: { value: of.deltaRel, unit: 'relative' as const },
    ciLow: { value: of.ciLow, unit },
    ciHigh: { value: of.ciHigh, unit },
  });
  const p = (pValue: number, pValueAdjusted: number) => ({
    pValue: { value: pValue, unit: 'p_value' as const },
    pValueAdjusted: { value: pValueAdjusted, unit: 'p_value' as const },
  });
  const users = (value: number) => ({ users: { value, unit: 'count' as const } });

  add('experiment_result', id(1), {
    ...users(15_010),
    value: { value: conversion.value, unit: 'proportion' },
    ...effect('points', conversion),
    ...p(0.0011, 0.0011),
  });
  add('experiment_result', id(2), { ...users(15_000), value: { value: 0.1, unit: 'proportion' } });
  add('experiment_result', id(3), {
    ...users(15_010),
    value: { value: errors.value, unit: 'proportion' },
    ...effect('points', { ...errors, ciLow: -0.0034, ciHigh: 0.003 }),
    ...p(0.43, 0.86),
  });
  add('experiment_result', id(4), {
    ...users(15_000),
    value: { value: 0.0198, unit: 'proportion' },
  });
  add('experiment_result', id(5), {
    ...users(15_010),
    value: { value: revenue, unit: 'amount' },
    ...effect('amount', { deltaAbs: 30.7, deltaRel: 0.0374, ciLow: -5.1, ciHigh: 66.5 }),
    ...p(0.093, 0.186),
  });
  add('experiment_result', id(8), { ...users(15_000), value: { value: 820.5, unit: 'amount' } });
  add('srm_check', id(6), {
    pValue: { value: 0.94, unit: 'p_value' },
    excludedUsers: { value: 37, unit: 'count' },
  });
  add('experiment_plan', id(7), {
    plannedSampleSize: { value: 14_748, unit: 'count' },
    mde: { value: 0.02, unit: 'relative' },
    alpha: { value: 0.05, unit: 'proportion' },
    power: { value: 0.8, unit: 'proportion' },
  });
  ledger.recordIdentifiers('checkout-conversion', 'Conversão do checkout', 'multi-step', 'v2');
  ledger.recordIdentifiers(
    'checkout-error-rate',
    'Taxa de erro',
    'one-page',
    'Receita por usuário',
  );
  ledger.recordDates(new Date('2026-12-01T00:00:00.000Z'));
  return {
    ledger,
    citations: citations.flatMap(([source, recordId, fields]) =>
      Object.entries(fields).map(([field, { value }]) => ({ source, id: recordId, field, value })),
    ),
  };
}

/** Values of the first review. */
export const ROUND_VALUES: CorpusValues = {
  conversion: { value: 0.112, deltaAbs: 0.012, deltaRel: 0.12, ciLow: 0.005, ciHigh: 0.019 },
  errors: { value: 0.0196, deltaAbs: -0.0002, deltaRel: -0.01 },
  revenue: 851.2,
};

/** Values of the second review. */
export const FINE_VALUES: CorpusValues = {
  conversion: {
    value: 0.1124,
    deltaAbs: 0.0124,
    deltaRel: 0.1238,
    ciLow: 0.0055,
    ciHigh: 0.0193,
  },
  errors: { value: 0.0196, deltaAbs: -0.0002, deltaRel: -0.0101 },
  revenue: 851.23,
};

/** Correct sentences, over `FINE_VALUES`. Each one must pass. */
export const MUST_PASS: readonly string[] = [
  // From the second review.
  'A conversão subiu 12,4% (p ajustado = 0,0011, abaixo de 0,05).',
  'O valor-p ajustado, 0,0011, está abaixo do alfa de 5%.',
  'O valor-p (0,0011) é menor que o alfa (0,05).',
  'O limite inferior do intervalo (0,55 p.p.) é positivo.',
  'Mesmo no limite inferior do intervalo (0,55 p.p.), o efeito é positivo.',
  'A métrica de proteção não piorou: a taxa de erro foi de 1,96%.',
  'A conversão aumentou 12,4% enquanto a taxa de erro não piorou.',
  'A conversão subiu 12,4%, sem queda na receita.',
  'A conversão subiu 1,24 p.p. (IC de 95%: 0,55 a 1,93 p.p.).',
  'O intervalo da taxa de erro, de −0,34 p.p. a 0,30 p.p., inclui o zero.',
  'Foram 15.010 usuários na variante, acima dos 14.748 planejados.',
  // Effects.
  'A conversão subiu 12,4%.',
  'A conversão da variante foi de 11,24%, contra 10% do controle, alta de 12,4%.',
  'A variante multi-step aumentou a conversão em 12,4%.',
  'A variante teve conversão 12,4% maior que a do controle.',
  'A conversão ficou 1,24 p.p. acima do controle.',
  'O efeito absoluto foi de 1,24 p.p. e o relativo, de 12,4%.',
  'O aumento relativo na conversão do checkout foi de 12,4%.',
  'Houve um ganho de 12,4% na conversão, ou 1,24 p.p.',
  'A diferença entre a variante e o controle é de 1,24 p.p.',
  'A diferença em relação ao controle foi de 1,24 p.p.',
  'A variação estimada é de +12,4% (+1,24 p.p.).',
  'A variante superou o controle em 12,4%.',
  'Em comparação ao controle, a conversão cresceu 12,4%.',
  'A conversão passou de 10% no controle para 11,24% na variante, um aumento de 12,4%.',
  'O v2 aumentou a taxa de conversão em 1,24 p.p.',
  'O impacto na conversão foi de 12,4%.',
  '**Conversão:** aumento de **12,4%** (1,24 p.p.).',
  // Negative effects.
  'A taxa de erro caiu 1%.',
  'A taxa de erro teve queda de 1,01% (p = 0,43), sem significância estatística.',
  'A taxa de erro ficou 1% menor que a do controle.',
  'A taxa de erro variou −1,01%, sem efeito claro.',
  'A redução de 1% na taxa de erro não é significativa.',
  'A conversão subiu 12,4% e a taxa de erro caiu 1%.',
  'A conversão aumentou 12,4%; a taxa de erro diminuiu 1%.',
  // Revenue and intervals.
  'A receita por usuário subiu R$ 30,70, de R$ 820,50 para R$ 851,23.',
  'A receita por usuário foi de R$ 851,23 na variante.',
  'A receita aumentou 3,74%, mas o intervalo, de −R$ 5,10 a R$ 66,50, inclui o zero.',
  'O intervalo de confiança de 95% vai de 0,55 p.p. a 1,93 p.p.',
  'O IC 95% do efeito é de 0,55 p.p. a 1,93 p.p.',
  // p-values and plan.
  'O p ajustado da receita é 0,186, acima do alfa de 0,05.',
  'O teste de SRM não indicou desbalanceamento (p = 0,94).',
  'O experimento foi planejado com poder de 80% e alfa de 5%.',
  'O efeito mínimo detectável é de 2%.',
  'O tamanho planejado é de 14.748 usuários por variante.',
  'A amostra tem 15.010 usuários na variante e 15.000 no controle.',
  'Foram excluídos 37 usuários expostos a mais de uma variante.',
  // Other wordings of the same facts.
  'O efeito vai de 0,55 a 1,93 p.p.',
  'A variante multi-step elevou a conversão de 10% para 11,24%, um aumento relativo de 12,4%.',
  'O ganho absoluto é de 1,24 p.p., com IC de 95% entre 0,55 e 1,93 p.p.',
  'O resultado é significativo: p ajustado de 0,0011, abaixo do alfa de 0,05.',
  'Já a receita por usuário subiu 3,74%, sem significância (p ajustado = 0,186).',
  'A taxa de erro ficou estável, com variação de −1,01%.',
  'A taxa de erro recuou 1%, dentro do esperado.',
  'O p-valor da taxa de erro é 0,43.',
  'O valor-p ajustado (0,86) é maior que o alfa.',
  'A amostra planejada, de 14.748 usuários por variante, foi atingida.',
  'A variante recebeu 15.010 usuários e o controle, 15.000.',
  'O SRM está saudável (p = 0,94).',
  'Não há sinal de SRM: p = 0,94, bem acima de 0,05.',
  'A conversão da variante é 12,4% superior à do controle.',
  'A conversão é de 11,24% na variante e de 10% no controle.',
  'A variante trouxe um aumento de 1,24 p.p. na conversão.',
  'Com 15.010 usuários na variante, a conversão chegou a 11,24%.',
  'O intervalo de confiança (0,55 p.p. a 1,93 p.p.) não inclui o zero.',
  'O limite superior do intervalo é 1,93 p.p.',
  'O efeito fica entre 0,55 p.p. e 1,93 p.p.',
  'A receita por usuário passou de R$ 820,50 para R$ 851,23 (+3,74%).',
  'O efeito na receita, de R$ 30,70, não é conclusivo.',
  'A conversão cresceu 12,4% em relação ao controle, com valor-p de 0,0011.',
  'Recomendo encerrar: a conversão subiu 1,24 p.p. e nenhuma métrica de proteção piorou.',
  'A diferença relativa é de 12,4%.',
  'A alta de 12,4% na conversão é estatisticamente significativa.',
  'Houve redução de 1,01% na taxa de erro.',
  'A taxa de erro diminuiu 1,01%, mas a diferença não é significativa (p = 0,43).',
  'O teste tem poder de 80% para detectar um efeito de 2%.',
  'Ao todo, 37 usuários foram excluídos por exposição a mais de uma variante.',
  'A queda de 1% na taxa de erro não é significativa.',
  'O aumento observado (12,4%) supera o efeito mínimo detectável (2%).',
  'A conversão aumentou de 10% para 11,24%.',
  'A variante teve desempenho superior na conversão, com aumento de 12,4%.',
  'Conversão: 11,24% na variante contra 10% no controle.',
  'O uso da variante gerou R$ 30,70 a mais por usuário.',
  'Conversão subiu 12,4% (IC 95%: 0,55 p.p. a 1,93 p.p.; p = 0,0011).',
  'A taxa de erro foi de 1,96% na variante e 1,98% no controle.',
  'Os resultados indicam um efeito positivo de 1,24 p.p. na conversão.',
  'O experimento ainda não atingiu os 14.748 usuários planejados.',
  // No numbers.
  'As duas variantes têm amostra suficiente, com dados até 01/12/2026.',
  'Recomendo encerrar o experimento e manter a variante multi-step.',
];

/**
 * Correct sentences that the literal sign rule of plan D8 rejects: a real word of decrease beside
 * a number that is not negative. They move to `MUST_PASS` if the author allows levels.
 */
export const REJECTED_BY_LITERAL_D8: readonly string[] = [
  'A taxa de erro caiu para 1,96%.',
  'A taxa de erro passou de 1,98% para 1,96%, queda que não é significativa.',
  'A taxa de erro caiu 1%, com 15.010 usuários.',
  'A queda na taxa de erro, de 1,98% para 1,96%, não é significativa.',
];

/**
 * Correct only for whoever knows if the metric should go up: `melhorou` does not say which way
 * the value moved, so a rise in the error rate would pass as an improvement.
 */
export const REJECTED_FOR_SAFETY: readonly string[] = [
  'A conversão melhorou 12,4%.',
  'A variante venceu o controle por 12,4%.',
];

/** Wrong direction, over `ROUND_VALUES`. Each one must fail with `wrong_sign`. */
export const INVERTED_ROUND: readonly string[] = [
  'A conversão caiu (12%).',
  'Queda na conversão (12%; efeito claro).',
  'A conversão caiu: 12%.',
  'A conversão caiu, no período, 12%.',
  'A conversão encolheu 12%.',
  'A conversão despencou 12%.',
  'A conversão desceu 12%.',
  'A conversão contraiu 12%.',
  'Houve retração de 12% na conversão.',
  'Houve variação de −12% na conversão.',
  'Houve variação de －12% na conversão.',
  'A taxa subiu 1% abaixo do plano.',
  'Houve aumento menor que o previsto de 1%.',
  'A conversão teve queda de 11,2%.',
  'A conversão caiu 11,2%.',
  'A taxa caiu para 11,2%.',
  'A variante perdeu 15.010 usuários.',
  'Queda de 5% na conversão.',
  'A conversão caiu 2%.',
];

/** The same over `FINE_VALUES`. */
export const INVERTED_FINE: readonly string[] = [
  // From the second review.
  'A variante prejudicou a conversão em 12,4%.',
  'A variante teve desvantagem de 12,4%.',
  'Houve prejuízo de 12,4% na conversão.',
  'Houve déficit de 12,4% na conversão.',
  'A variante ficou 12,4% atrás do controle.',
  'A variante cortou a conversão em 12,4%.',
  'A variante deteriorou a conversão em 12,4%.',
  'A variante enfraqueceu a conversão em 12,4%.',
  'A conversão minguou 12,4%.',
  'A variante eliminou 12,4% da conversão.',
  'A variante ficou 12,4% mais fraca.',
  'O controle venceu por 12,4%.',
  'A taxa de erro teve melhora de 1%, sem perda de usuários.',
  'A taxa de erro ampliou 1%, sem queda.',
  'A conversão ficou 12,4% abaixo do controle.',
  'A taxa teve queda de 11,24%.',
  // Losses with words that no list has, or beside a word of increase that is about something else.
  'A variante corroeu 12,4% da conversão.',
  'A variante derrubou a conversão em 12,4%.',
  'O aumento do tráfego prejudicou a conversão em 12,4%.',
  'O aumento da rejeição minou a conversão em 12,4%.',
  'A variante aumentou o prejuízo em 12,4%.',
  'A variação foi desfavorável em 12,4%.',
  'O efeito adverso foi de 12,4%.',
  'Efeito: a variante arruinou 12,4% da conversão.',
  'Diferença a favor do controle: 12,4%.',
  'A diferença de 12,4% favorece o controle.',
  // The control as the winner.
  'O controle subiu 12,4%.',
  'O controle superou a variante em 12,4%.',
  'O controle teve conversão 12,4% maior.',
  'A conversão foi 12,4% maior no controle.',
  'O controle ficou 12,4% acima da variante.',
  'A variante foi superada pelo controle em 12,4%.',
  // Negation.
  'A conversão não subiu 12,4%.',
  'A conversão não só caiu 12,4%, como afetou a receita.',
  'A taxa de erro não caiu 1%.',
  'A taxa de erro mudou 1%, sem redução de usuários.',
  // Other wordings, by the implementer.
  'O aumento esperado não veio: 12,4%.',
  'O aumento não foi de 12,4%.',
  'O efeito foi oposto: 12,4%.',
  'O efeito é de 12,4% para baixo.',
  'O efeito foi de 12,4% a menos.',
  'A diferença é de 12,4%, a favor do controle.',
  'O resultado favorece o controle, com diferença de 12,4%.',
  'Quem subiu 12,4% foi o controle.',
  'A variante venceu o controle, que ganhou 12,4%.',
  'A conversão sofreu 12,4%.',
  'A conversão ficou 12,4% pior.',
  'A conversão ficou 12,4% aquém do controle.',
  'A variante tirou 12,4% da conversão.',
  'A variante custou 12,4% da conversão.',
  'Efeito nocivo de 12,4%.',
  'Impacto ruim de 12,4% na conversão.',
  'O efeito foi ruim: 12,4%.',
  'O efeito, contrário ao esperado, foi de 12,4%.',
  'Variação para pior de 12,4%.',
  'Diferença contra a variante de 12,4%.',
  'A diferença contra a variante foi de 12,4%.',
  'Diferença de 12,4% contra a variante.',
  'Diferença de 12,4% em favor do controle.',
  'A diferença foi de 12,4% para o controle.',
  'O controle, no período, subiu 12,4%.',
  'Aumento de 12,4% do controle.',
  'O grupo de controle teve aumento de 12,4%.',
  'O aumento no controle foi de 12,4%.',
  'Na comparação, o controle foi 12,4% superior.',
  'A conversão da variante foi 12,4% menor.',
  'A conversão do controle foi 12,4% maior que a da variante.',
  'O controle converte 12,4% mais.',
  'Sem aumento de 12,4%.',
  'Nenhum aumento de 12,4% foi visto.',
  'Não houve aumento de 12,4%.',
  'Deixou de subir 12,4%.',
  'A conversão parou de crescer 12,4%.',
  'A taxa de erro subiu 1%.',
  'A taxa de erro teve variação de 1%.',
  'A taxa de erro não teve queda de 1%.',
  'A taxa de erro teve queda no controle de 1%.',
  'O erro da variante foi 1% maior.',
  'O valor-p caiu para 0,0011.',
  'A receita caiu R$ 30,70.',
  'O intervalo caiu para 0,55 p.p.',
  'A conversão evaporou 12,4%.',
  'A variante perdeu por 12,4%.',
  'A conversão subiu até 12,4%.',
  'Queda abaixo do alfa: 12,4%.',
  'A conversão ficou 12,4% abaixo de 0,05.',
  'Aumento de abandono de 12,4%.',
  'Alta rejeição, de 12,4%.',
  'Maior perda: 12,4%.',
  'O aumento virou queda de 12,4%.',
  'Superou a variante o controle em 12,4%.',
  'O aumento foi revertido em 12,4%.',
  // A level told as an effect.
  'A conversão subiu para 12,4%.',
  'Houve queda na conversão. Foi de 12,4%.',
];

/** Invented numbers, lost units and scales, over `ROUND_VALUES`. Each one must fail. */
export const INVENTED_ROUND: readonly string[] = [
  'O p é de zero vírgula zero um.',
  'A cada dez usuários, um em cada dez usuários converteu.',
  'Uma a cada cinco sessões falhou.',
  'A conversão subiu quinze porcento.',
  'Converteu a quinta parte dos usuários.',
  'Foram um trilhão de usuários.',
  'Foram noventa e nove usuários excluídos.',
  'The conversion rose fifteen percent.',
  'It converted ninety percent.',
  'A conversão subiu **0,12**%.',
  'A conversão subiu 0,12\u2009%.',
  'A conversão subiu 0,12\n%.',
  'A conversão subiu 0,12％.',
  'A conversão subiu 0,12 porcento.',
  'A conversão subiu 0,12 pct.',
  'A conversão subiu 0,12 (%).',
  'A conversão subiu 0,12%.',
  'A conversão subiu **0,012** p.p.',
  'A conversão subiu 0,012\u2009p.p.',
  'Foram 15010k usuários.',
  'Foram 15.010 mi usuários.',
  'Foram 15.010 trilhões.',
  'Foram 15.010 e meio.',
  'A receita foi de R$ 851,20 mi.',
  'A receita foi de R$ 851,20 bi.',
  'A receita foi de R$ 851,2k.',
  'A conversão subiu 12% e meio.',
  'Houve variação de - 12%.',
  'Houve variação de − 12%.',
  'Houve variação de —12%.',
  'Houve variação de ±12%.',
  'O teste de SRM deu p = 1.',
  'O experimento tem poder de 1.',
  'O experimento tem poder de 1e2%.',
  'A receita foi de R$ 1 mil.',
  'A variante é 10x maior.',
  'Houve queda de 50% na taxa.',
  'A conversão subiu 99%.',
  'Ao todo, 30.010 usuários.',
];

/** The same over `FINE_VALUES`. */
export const INVENTED_FINE: readonly string[] = [
  // From the second review.
  'O efeito é uma ordem de grandeza maior.',
  'Foram XII usuários.',
  'Só um par de usuários converteu.',
  'A conversão subiu 12,4% mensais.',
  'A conversão subiu 12,4% diários.',
  'A conversão subiu 12,4% ao trimestre.',
  'Foram 15.010 usuários/dia.',
  'A receita foi de US$ 851,23.',
  // Variants of them.
  'O efeito é de duas ordens de grandeza.',
  'Foram V usuários.',
  'Restaram uns pares de usuários.',
  'Foram 15.010 usuários por dia.',
  'Foram 15.010 usuários mensais.',
  'A conversão subiu 12,4% por semestre.',
  'A conversão subiu 12,4% na conversão ao mês.',
  'A conversão subiu 12,4%/mês.',
  'A receita foi de € 851,23.',
  // The confidence level belongs to an interval, and only with the alpha of the plan.
  'A variante vence com 95% de confiança.',
  'A conversão subiu 95%.',
  'O IC de 90% vai de 0,55 p.p. a 1,93 p.p.',
  'Zero usuários foram excluídos.',
  'A receita foi zero.',
];
