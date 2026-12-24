# ADR-018 — `LlmClient` sobre `@langchain/anthropic`

| Campo  | Valor                                                                |
| ------ | -------------------------------------------------------------------- |
| Status | Aceito                                                               |
| Data   | 24/12/2026                                                           |
| Spec   | 004 (FR-011, FR-012, Q1, Q7; plano `agents-core`, D1, D5, D14 e D16) |

## Contexto

Os agentes usam LangGraph.js e modelos Claude. Os testes e o CI rodam sem chave e sem rede, o eval set precisa repetir respostas reais, e o orçamento exige contar todo token cobrado, inclusive o de respostas recusadas ou cortadas.

## Decisão

- **Interface própria.** Os grafos só conhecem `LlmClient.complete(request)`, que devolve uma saída validada por Zod ou chamadas de ferramenta, sempre com o uso de tokens. Falhas são `LlmError` com um motivo fixo e o uso, quando houve cobrança.
- **Três implementações**, escolhidas por `AGENTS_LLM_MODE`: `live` (API), `fake` (roteiro por nó) e `recorded` (resposta gravada, achada pelo hash do pedido). Uma gravação ausente é erro e nunca vira chamada real.
- **`@langchain/anthropic` por baixo da `live`** (Q1), com saída estruturada por `output_config.format`, `effort` explícito, sem `tool_choice` forçado e sem `temperature`. O `withStructuredOutput` padrão força uma ferramenta, o que os modelos atuais recusam.
- **O motivo de parada vem antes do conteúdo.** Recusa, corte e quebra de schema descartam a resposta. A saída passa de novo pelo Zod, porque a API não aplica limites de tamanho nem de intervalo.
- **Mensagens só crescem.** A resposta volta inteira no pedido seguinte, com os blocos de raciocínio, que só valem no contexto em que foram gerados.
- **Endereço da API sempre explícito** e LangSmith bloqueado na subida: nenhuma variável de ambiente desvia prompts para outro serviço.
- **Modelos por variável de ambiente:** `claude-sonnet-5-5` para parecer e chat e `claude-haiku-5-5` para tarefas curtas. O serviço não sobe com um modelo sem preço cadastrado.

## Alternativas consideradas

- **SDK oficial direto:** menos camadas, mas a Q1 escolheu o LangChain para seguir o LangGraph. A interface permite a troca sem mexer nos grafos.
- **`ChatModel` do LangChain nos grafos:** dispensa a interface, mas espalha pelos nós o tratamento de motivo de parada, uso e orçamento.
- **`claude-sonnet-5-6`:** mesmo preço, porém não permite desligar o raciocínio, que conta no teto de saída, e a versão do LangChain que o conhece ainda não cumpria os 14 dias de publicação. A troca é por variável, depois de um `eval:live` comparando os dois.

## Consequências

- Mudar o prompt, o modelo, as ferramentas ou o schema muda o hash e exige gravar de novo.
- As gravações guardam o pedido inteiro, o que permite revisá-las e procurar dados pessoais nelas (NFR-007). Só dados sintéticos podem ser gravados.
- O cliente real é testado contra um servidor HTTP local. O comportamento da API de verdade só é conferido no `eval:live`.
- A tabela de preços é mantida à mão: uma mudança de preço exige um PR.
