# packages/stats

Estatística de experimentos (`@lever/stats`), seção 8 da spec 002: teste z de proporções, t de Welch, método delta para razões, CUPED, SRM, Holm e tamanho de amostra.

**Reservado ao autor** (AGENTS.md). Por enquanto só existem as assinaturas, que lançam `not implemented`, e a classe `StatsInputError`.

## Testes

```bash
pnpm --filter @lever/stats test          # suíte normal (contratos e exports)
pnpm --filter @lever/stats test:author   # testes que exigem a implementação
```

Os testes em `test/author/` ficam fora do `pnpm test` até a implementação existir. Quando todos passarem, mova `test/author/` para a suíte principal (`vitest.config.ts`).
