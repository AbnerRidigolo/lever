# ADR-016 — Verificação determinística dos números dos agentes

| Campo  | Valor                                                                 |
| ------ | --------------------------------------------------------------------- |
| Status | Aceito                                                                |
| Data   | 24/12/2026                                                            |
| Spec   | 004 (US-2, FR-003, FR-004, NFR-005; plano `agents-core`, D7, D8 e D9) |

## Contexto

Um parecer com um número inventado é pior do que nenhum parecer: ele parece análise e leva a uma decisão errada. Modelos de linguagem erram contas, trocam unidades e arredondam mal, e um segundo LLM como juiz tem os mesmos defeitos.

## Decisão

- **Citação obrigatória.** Todo número de um texto gerado confere com uma citação, que aponta para um campo de um registro lido por uma ferramenta **na mesma execução**, com o valor gravado.
- **Verificador em código, sem LLM.** `services/agents/src/grounding` extrai os números do texto (formatos pt-BR e en), compara valor, unidade e sinal com o citado e lista todos os problemas. O texto reprovado volta uma vez ao modelo; se reprovar de novo, nada chega ao console.
- **Tolerância só de exibição.** Meia unidade da última casa escrita, até 5% do valor gravado. Contagens são exatas, e um valor diferente de zero não pode aparecer como zero.
- **Nenhuma ferramenta de cálculo.** As ferramentas só devolvem valores já gravados pela estatística. Um número derivado reprova, mesmo com a conta certa.
- **Na dúvida, reprova.** O extrator é uma lista de permissão: um numeral só é lido em formato, unidade e vizinhança conhecidos. Todo o resto reprova, como frações, "metade", "15k" e números por extenso, menos contagens de dois a dez antes de um substantivo conhecido ("duas variantes"). Uma lista de proibição deixava passar cada forma não prevista.
- **Sinal ao pé da letra (D8).** Uma palavra de queda exige valor negativo, seja qual for o campo citado. Por isso "caiu para 11,2%" reprova. Aceitar níveis ("para", "de X para Y") depende de decisão do autor; a regra está em uma função, `signMatches`. Não contam como queda a palavra negada logo antes, a comparação de um valor-p, do alfa ou do poder, e `limite inferior`.
- **Direção por lista de permissão.** Além da D8, um efeito sem sinal só passa se uma palavra conhecida o governa: de alta ou neutra ("efeito de") quando é positivo, de queda quando é negativo. Uma lista de palavras de perda sempre deixa escapar a próxima ("prejudicou", "corroeu"). O sinal explícito dispensa a palavra.
- **Dois corpora versionados.** `test/grounding-corpus.ts` guarda frases corretas que precisam passar e frases erradas que precisam reprovar. Quando os dois objetivos entram em conflito, vale a segurança.
- **O núcleo confere de novo.** O grafo usa o verificador para revisar o texto, mas o serviço repete a verificação antes de gravar ou enviar.
- **Resumo e ressalvas** não têm citações no contrato. Só podem repetir números citados em algum achado.
- **Decisões por regra.** SRM, tamanho planejado e métrica de proteção são regras em código (`rules.ts`, do autor) aplicadas sobre a saída do modelo.

## Alternativas consideradas

- **LLM como juiz:** entende contexto, mas não dá garantia, custa mais e muda de resposta. Pode ser usado para clareza no eval set, nunca como critério.
- **Texto com marcadores (`{{deltaAbs}}`) preenchidos por código:** elimina o número errado, mas engessa a escrita e exige que o modelo acerte flexão, unidade e sinal em volta de um valor que não vê.
- **Saída só estruturada, sem prosa:** segura, mas é o que a tabela de resultados já mostra.
- **Conferir contra tudo o que foi lido, sem citação:** mais simples para o modelo, mas aceita coincidências e não dá o link até a célula.

## Consequências

- **Limite conhecido.** O verificador não sabe se a frase atribui o número à métrica ou à variante certa, nem interpreta negações. O eval set cobre isso.
- Reprova textos corretos em formatos que ele não aceita, como `1–2%`, `p < 0,0001`, `15.010 pedidos`, "caiu para 11,2%", "melhorou 12%" e "95% de confiança". Os prompts precisam evitá-los; a lista está no README do serviço.
- O texto só é enviado depois de verificado por inteiro, então o chat não transmite palavra por palavra (NFR-002).
- Métricas offline de modelos, pesos das variantes e contagens do SRM são lidos, mas não podem ser citados. Mudar isso exige uma fonte nova em `packages/schemas`.
