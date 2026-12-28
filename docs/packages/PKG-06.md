# PKG-06 — recuperação, respostas e avaliação

Base normativa local no head revisado do PKG-05: RF-07, RNF-01/06, AL-01/05/06/08/12/14/16 na matriz do PKG-00B, contratos C1–C5 e gates G1/G3/G4. [Decisão e dependências](../decisions/pkg-05-pkg-06-partial-gate.md).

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
| `POST /v1/knowledge/answers` | `{question,scope?,mode?,modelRevision?,preferences?}`; retorna `partial`, `contradiction` ou `abstained`, com citações inline na forma de referências numéricas. O adaptador do perfil selecionado sugere índices; só o servidor resolve e emite trechos. A autorização atual é reavaliada antes de cada uso de evidência, inclusive contexto relacionado e adjacente, rerank, geração e saída. |
| `POST /v1/knowledge/general` | Complemento opt-in com perfil Ollama elegível, permissão no escopo e rótulo `source: general`. Usa apenas a consulta, sem acesso a conteúdo, ferramentas ou citações corporativas. |
| `GET /v1/knowledge/citations/{pageId}/{publicationId}/{chunkId}` | Revalida página, publicação corrente, chunk e anexo limpo, e responde 404 após revogação ou retirada. Inclui versão, bloco, offsets em pontos de código, hierarquia e data. |
| `GET/POST /v1/provider-profiles` | Perfil de Ollama, OpenAI, Anthropic, Gemini, Azure OpenAI, Bedrock ou OpenAI-compatible versionado por ID. `/{id}/connection-tests` usa entrada sintética; `/{id}/activate` exige perfil validado, avaliação vigente aprovada e ambiente descartável até G4. Escritas exigem `knowledge.govern`, sessão de pessoa e step-up. |
| `GET/POST /v1/instruction-revisions` | Preferências por tenant, espaço ou canal web, com criação, edição e teste de rascunho, ativação e restauração como nova revisão. Política de segurança e citações fica no código acima das instruções. |
| `GET/POST /v1/evaluation-runs` | Avaliação local do perfil com dataset sintético versionado pt/en. Registra métricas e tokens retornados pelo modelo, e exige aprovação explícita da execução antes da ativação. Separado do benchmark de recuperação com A/B. |

O `KM_RAG_MODEL_SOCKET` é um socket Unix montado sob `/km-ocr`, com um servidor local compatível com `POST /api/generate`, sem seleção de destinos pelo cliente. O modo inicial sem perfil fornece apenas trechos fundamentados. O perfil semântico de consulta reutiliza a configuração e o índice ativos do PKG-05 pelo socket. O status do pacote e as lacunas do contrato integral ficam em [PROGRESS.md](../PROGRESS.md).

A seleção por modelo admite cache estrito por 60 s, em memória de cada réplica. A chave vincula tenant, principal, época de política, consulta, revisões ativas e evidência na ordem entregue ao modelo. A aplicação reautoriza antes de consultar o cache e antes de resolver a saída. Durante a inferência, o backend monitora a época e as autorizações e cancela a chamada HTTP ou encerra o socket em caso de revogação ou falha da verificação. O hit retorna zero tokens de geração; a consulta híbrida continua sendo executada sob a ACL atual.

A migração 15 amplia `instruction-revisions` para escopos tenant (padrão), espaço (UUID) e canal web (resolvido no servidor). A ativação substitui somente a revisão do mesmo escopo. Preferências tipadas da consulta têm a menor prioridade. Glossário e evidências permanecem dados no prompt. O backend valida a estrutura e os índices do retorno e resolve apenas citações reautorizadas. Canais adicionais dependem do contexto autenticado nas respectivas integrações.

`GET /v1/knowledge/usage` exige `knowledge.govern` e retorna agregados UTC por tenant, dia, operação, origem da evidência e revisão do modelo. Contabiliza solicitações concluídas, chamadas com retorno do modelo, tokens retornados, hits e soma das latências anteriores ao registro. Hits não acrescentam tokens. Avaliações de modelo e medições de recuperação usam conjuntos sintéticos versionados distintos. As métricas observadas não são SLO nem previsão de faturamento.

## Governança C5 e despacho

- `GET /v1/provider-profiles?space=<id>` e `GET /v1/provider-profiles/{id}` devolvem metadados e fingerprint. `POST` cria um rascunho com `provider`, `model`, `scope`, `scopeId`, `endpointAlias`, `settings` e `credential`. Apenas `model` é obrigatório no perfil Ollama padrão. `PATCH /{id}` edita somente rascunhos. `DELETE /{id}` aposenta a revisão e remove seu segredo. `POST /{id}/restore` cria um rascunho e aceita uma nova credencial. O segredo é cifrado por tenant e revisão e tem entrada exclusiva de escrita.
- O perfil ativo do espaço solicitado tem precedência sobre canal web e tenant. `modelRevision` seleciona a revisão ativa ou uma revisão validada, aprovada e marcada `allowOverride` no escopo mais específico vigente. Regras do provedor e ACL precedem a chamada e são verificadas durante a inferência. A política externa começa vazia, exige autorização explícita para material interno e admite confidencial apenas no perfil que o autoriza. Material restrito fica no caminho local. A entrada e saída são limitadas, timeout chega a 12 s, duas vagas interativas por tenant e uma vaga de avaliação são reservadas no PostgreSQL e fallback extrativo depende de opção explícita. O orçamento remoto de cada tenant e dia UTC é reservado atomicamente antes do despacho em transação separada. As unidades conservadoras somam bytes dos prompts e limite de tokens de saída. O consumo real retornado fica em métricas distintas.
- `PATCH /v1/instruction-revisions/{id}` edita rascunho. `POST /{id}/tests` valida e mostra as preferências da revisão e habilita sua ativação. Editar um rascunho invalida o teste anterior. `DELETE /{id}` aposenta e `POST /{id}/restore` cria nova revisão. Ativação e retirada incrementam a época e invalidam seleção em cache. Alterações em escopo de espaço exigem governança também no recurso.
- OpenAI, Anthropic e Gemini usam hosts fixos. Azure identifica recurso e deployment. Bedrock usa Converse com chave de API bearer. OpenAI-compatible resolve alias por mapa do operador `KM_RAG_COMPATIBLE_ENDPOINTS`. As requisições são HTTPS sem redirecionamento, com resposta limitada e cancelável. O Compose padrão continua isolado. O despacho remoto em laboratório exige marcador descartável, `KM_RAG_REMOTE_LAB=1`, saída HTTPS autorizada e evidência fora do modo stub. Nenhum provedor foi homologado ou liberado por este PR.

## Respostas escritas pelo modelo local

O chat web de uma organização liberada devolve o estado `answered`: uma afirmação por linha, `citations[].quotes` com a cópia literal e `citations[].changed` quando a fonte ganhou versão nova. `changed` no nível da resposta indica mudança em qualquer fonte lida. `POST /v1/knowledge/answers` chamado diretamente e os canais continuam sem texto do modelo. Provedores remotos seguem no formato extrativo anterior, restritos ao laboratório.

A liberação depende de `KM_AI_LOCAL_TENANTS`, lista exata de organizações, vazia por padrão. Teste, avaliação, ativação e índice semântico pela ponte respondem 409 fora dela.
