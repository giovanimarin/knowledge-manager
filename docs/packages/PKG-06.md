# PKG-06 — recuperação, respostas e avaliação

Base normativa local no head revisado do PKG-05: RF-07, RNF-01/06, AL-05/06/08/12/14/16 na matriz do PKG-00B, contratos C1–C5 e gates G1/G3/G4. [Decisão e dependências](../decisions/pkg-05-pkg-06-partial-gate.md).

| Marco | Entrega | Aceite |
| --- | --- | --- |
| N1 | Busca híbrida, rerank, contexto e resolução de citações versionadas | Autorização precede leitura de vetores/texto, rerank e uso de contexto. FTS + vetor compatível com perfil ativo, fusão, dedup, metadados, adjacência e orçamento. A/B/C, fonte bloqueada, retirada, ACL revogada, anexos e offsets |
| N2 | Geração fundamentada e configuração de modelos e instruções | Portas locais/remotas sujeitas a política; validação e ativação auditáveis, revisão/restauração de instruções, hierarquia invariável, orçamento e medição real. Citar fontes válidas, sinalizar parcial/contradição ou abster-se; reautorizar antes da emissão |
| N3 | Avaliação versionada e comparação | Fixtures pt-BR/en com fonte esperada e negativos de autorização, injection e citações inventadas; recall@10, validade de citações, abstenção, latência e consumo; aprovação humana para promoção. RNF-06 permanece hipótese até medição |

Publicar evidências do SHA de review e repetir regressões PKG-01–05. O PKG-07 integra o chat e o ciclo completo de conversas sobre C4. Preservar gate G4 de conectores no PKG-05 e evidência de modelo em separado. Custo externo autorizado para esta execução é zero.

## Operações e limites atuais

| Operação | Contrato verificado ou planejado |
| --- | --- |
| `GET /v1/search?q=&scope=&mode=&category=&tag=` | Sessão C1, autorização `knowledge.query` e `content.read` em cada página; retorna no máximo dez trechos publicados elegíveis. Filtros estreitam escopo. Os modos são `hybrid` (padrão), `lexical` e `semantic`. Rerank combina posição nos dois índices e cobertura do texto, com orçamento conservador por bytes. |
| `POST /v1/knowledge/answers` | `{question,scope?}`; retorna `partial`, `contradiction` ou `abstained`, com citações inline na forma de referências numéricas. O modelo local sugere índices; só o servidor resolve e emite trechos. A autorização atual é reavaliada antes de cada uso de evidência, inclusive contexto adjacente, rerank, geração e saída. |
| `GET /v1/knowledge/citations/{pageId}/{publicationId}/{chunkId}` | Revalida página, publicação corrente, chunk e anexo limpo, e responde 404 após revogação ou retirada. Inclui versão, bloco, offsets em pontos de código, hierarquia e data. |
| `GET/POST /v1/provider-profiles` | Perfil local versionado por ID. `/{id}/connection-tests` usa entrada sintética; `/{id}/activate` exige perfil validado, avaliação vigente aprovada e ambiente descartável até G4. Escritas exigem `knowledge.govern`, sessão de pessoa e step-up. |
| `GET/POST /v1/instruction-revisions` | Preferências por tenant, criação de rascunho, ativação e restauração como nova revisão. Política de segurança e citações fica no código acima das instruções. |
| `GET/POST /v1/evaluation-runs` | Avaliação local do perfil com dataset sintético versionado pt/en. Registra métricas e tokens retornados pelo modelo, e exige aprovação explícita da execução antes da ativação. Separado do benchmark de recuperação com A/B. |

O `KM_RAG_MODEL_SOCKET` é um socket Unix montado sob `/km-ocr`, com um servidor local compatível com `POST /api/generate`, sem seleção de destinos pelo cliente. O modo inicial sem perfil fornece apenas trechos fundamentados. O perfil semântico de consulta reutiliza a configuração e o índice ativos do PKG-05 pelo socket. O status do pacote e as lacunas do contrato integral ficam em [PROGRESS.md](../PROGRESS.md).

A seleção por modelo local admite cache estrito por 60 s, em memória de cada réplica. A chave vincula tenant, principal, época de política, consulta, revisões ativas e evidência na ordem entregue ao modelo. A aplicação reautoriza antes de consultar o cache e antes de resolver a saída. Durante a inferência, o backend monitora a época e as autorizações e encerra a chamada ao socket em caso de revogação ou falha da verificação. O hit retorna zero tokens de geração; a consulta híbrida continua sendo executada sob a ACL atual.

A migração 15 amplia `instruction-revisions` para escopos tenant (padrão), espaço (UUID) e canal web (resolvido no servidor). A ativação substitui somente a revisão do mesmo escopo. Preferências tipadas da consulta têm a menor prioridade. Glossário e evidências permanecem dados no prompt. O backend valida a estrutura e os índices do retorno e resolve apenas citações reautorizadas. Canais adicionais dependem do contexto autenticado nas respectivas integrações.

`GET /v1/knowledge/usage` exige `knowledge.govern` e retorna agregados UTC por tenant, dia e operação. Contabiliza solicitações concluídas, chamadas com retorno do modelo, tokens retornados, hits e soma das latências anteriores ao registro. Hits não acrescentam tokens. Avaliações de modelo e medições de recuperação usam conjuntos sintéticos versionados distintos. As métricas observadas não são SLO nem previsão de faturamento.
