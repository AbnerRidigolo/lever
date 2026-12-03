# packages/stats

Estatística de experimentos (`@lever/stats`), seção 8 da spec 002: teste z de proporções, t de Welch, método delta para razões, CUPED, SRM, Holm e tamanho de amostra.

**Reservado ao autor** (AGENTS.md). Por enquanto só existem as assinaturas, que lançam `not implemented: reserved for author`, e a classe `StatsInputError`. Nenhuma fórmula está em `src/`.

## Testes

```bash
pnpm --filter @lever/stats test          # suíte normal (contratos, exports e fixtures): 4 testes, verdes
pnpm --filter @lever/stats test:author   # testes que exigem a implementação: 27 testes
```

São 27 testes em `test/author/`, escritos a partir da spec e fora do `pnpm test` até a implementação existir:

- `reference.author.test.ts` (17): valores de referência, AC-5.1 a 5.5, AC-6.1, AC-6.2, AC-6.4, AC-7.1, AC-7.3, AC-8.1, AC-8.3, AC-8.4 e o roteamento de `compareVariants`. Tolerância relativa de 1e-6 (seção 8.6); o tamanho de amostra exige o inteiro exato.
- `edge-cases.author.test.ts` (6): `n < 2`, variância zero, média do controle zero, denominador zero e p-valor fora de [0, 1] exigem `StatsInputError` com o `code`, nunca `NaN`.
- `simulation.author.test.ts` (4): simulações com semente fixa, AC-9.2 a 9.4 e CUPED (seção 8.6). O gerador (`simulate.ts`) só produz dados.

Hoje todos os 27 falham, e só com `not implemented`. Quando todos passarem, mova `test/author/` para a suíte principal (`vitest.config.ts`).

## Interpretações para confirmar (D6)

A seção 8.3 está "a confirmar pelo autor", então os testes fixam estas escolhas. Se discordar, mude a fixture, não o teste.

1. Conversão: p-valor com variância combinada; IC de Wald com variâncias separadas.
2. Variâncias amostrais com `n - 1`.
3. Efeito relativo: `delta / média do controle`, IC pelo método delta. **O IC relativo do Welch usa o quantil normal, não o t com os graus de liberdade de Welch.** Pergunta para o autor: prefere o quantil t?
4. Razão: `Var(R) = (s²_num/μ_d² - 2 μ_n s_nd/μ_d³ + μ_n² s²_den/μ_d⁴) / n`.
5. CUPED: θ das variantes juntas; na conversão ajustada o p-valor usa a variância ajustada por variante.
6. Tamanho de amostra: Bonferroni (`α / (variantes - 1)`) no lugar do Holm, arredondado para cima.
7. SRM: esperado = total × peso / 10.000; gl = k - 1.
8. Holm: máximo acumulado de `min(1, (m - j + 1) p_(j))`, na ordem da entrada.
9. Códigos de erro: denominador zero na razão é `invalid_input`; `n < 2` (ou `n = 0` na conversão) é `insufficient_data`.

## Fixtures

`test/fixtures/reference.json` é a saída de `test/fixtures/generate.py`, que usa só a biblioteca padrão do Python, com a fórmula comentada ao lado de cada valor. A suíte normal confere que o JSON é o que o script imprime (tolerância relativa de 1e-9) e que toda entrada passa pelos schemas de `@lever/schemas`.

**Ao mudar o `generate.py`**, regenere e formate o JSON:

```bash
python3 packages/stats/test/fixtures/generate.py > packages/stats/test/fixtures/reference.json
npx prettier --write packages/stats/test/fixtures/reference.json
```

Como o scipy não está disponível no ambiente, pedimos uma conferência única, com registro do resultado aqui:

- `scipy.stats.ttest_ind_from_stats(..., equal_var=False)` para o Welch;
- `statsmodels.stats.proportion.proportions_ztest` para a conversão;
- `NormalIndPower().solve_power` para o tamanho de amostra. Na conversão, use `effect_size = mde / sqrt((p1 q1 + p2 q2) / 2)`, que dá a mesma fórmula da D6.6.
