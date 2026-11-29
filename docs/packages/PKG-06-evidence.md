# PKG-06 — harness RNF-02 e holdout RNF-06 (issue #19)

Estado: preparado para revisão independente, **sem aceite**. Base local inspecionada `0492d111dda11f81f4db1f980399b5bb9438e900`; delta desta tarefa sem commit. PR pretendido: draft contra `feat/pkg-06`. A referência dessa base não está disponível localmente. Rede, commits e push proibidos nesta execução: o PR não foi publicado. [Corpo preparado](PKG-06-evidence-pr-draft.md).

PKG-05 permanece **85% (14/16)**, N3.3/N3.4 e G4 abertos. Modelo real e aceite RNF-02/RNF-06 pendentes. V1 integral, AL-09 e demais adiamentos preservados. Este trabalho acrescenta ferramentas e dados de teste; não promove perfil nem altera runtime, políticas, workflows ou conectores.

## Contratos verificáveis e rastreabilidade

Normas: AL-05/06/08/12/14/16 e RF-07 via [PKG-06](PKG-06.md), C1/C4/C5, [gate parcial](../decisions/pkg-05-pkg-06-partial-gate.md) e [gate de modelo](PKG-06-model-gate.md). As novas operações são ferramentas locais, não endpoints de produto.

| Capacidade / operação | Entrada e permissão | Saída / positivo | Negativo e evidência |
| --- | --- | --- | --- |
| RNF-02 `benchmark(config, read)` | Rounds limitados, 1–20 slots concorrentes, um token por slot por workload; cada request usa C1 corrente. Somente GET de página ou busca | Amostras HTTP monotônicas por operação, filtro, cache, status; p50/p95/p99 nearest-rank e n de sucesso e de todas as tentativas | Rejeita URL externa, escrita, estágio/filtro incompatível, IDs duplicados; falhas de transporte preservadas com status null. Testes de concorrência, falhas e redação |
| RNF-02 `unixRead(socket, workload)` | Socket local já provisionado, sessão fora do repositório | Duração até consumo integral da resposta, status HTTP; sem persistir corpo, URL ou token | Timeout 10 s e limite 4 MiB. Teste HTTP local de 200/503 permanece ativo e bloqueado por EPERM |
| RNF-06 `evaluate(corpus, observations)` | Holdout versionado e observações completas do mesmo caso/ator/estado; resolução de citações sob C1 | Recall documental top10 deduplicado, validade, precisão relevante, abstenção e vazamentos por idioma com numeradores/denominadores | Duplicados, desconhecidos e observações inválidas rejeitados; ausências, recall insuficiente, citação inválida, vazamento e abstenção falha visíveis. Sem observação não há medição |

Evidências por commit ficam pendentes porque commits estão proibidos; o checkpoint liga arquivos e comandos ao SHA-base, sem atribuir ao head histórico validação deste delta. Build, format, lint, strict typecheck, contratos, integração, migração, Playwright, isolamento, segurança e SBOM/licenças obrigatórios do head continuam pendentes. Nenhum gate foi relaxado.

## ADR local — transporte e avaliação independentes (proposta para revisão)

Reutilizar `node:test`, `performance.now`, padrão de percentis do benchmark existente e formato das citações do smoke. Separar o holdout de `corpus-v1.json` e do dataset embutido de C5. O corpus novo nunca é importado pelo runtime nem pelo treino/ativação do perfil. Sem dependências novas ou artefatos de terceiros. O transporte de benchmark é somente Unix HTTP, utilizável em um laboratório que já exponha a API por socket; o Compose atual não oferece esse socket automaticamente. Isso evita introduzir endpoints remotos nesta ferramenta, mas requer preparação do laboratório. Não alterar políticas ou orchestrator para contornar a limitação. O cliente mede somente leitura e recuperação; spans internos e geração são evidências separadas, ainda ausentes. O relatório sempre mantém `acceptance: blocked`, inclusive com fixture perfeita: revisão e atestados são externos ao scorer.

## Reprodução RNF-02

1. Em laboratório local descartável, sem egress, com dependências já disponíveis offline, usar a infraestrutura e o seed de `scripts/knowledge-integration.mjs` como referência. Não executar o smoke completo aqui: ele depende de Compose/serviços e inclui fixtures de conectores fora desta tarefa. Manter conectores produtivos bloqueados. Provisionar a API local atrás de socket Unix com o mesmo caminho `/v1`, sem modificar políticas. Sem essa infraestrutura, registrar bloqueio, não substituir por readiness, loop vazio ou servidor stub.
2. Fixar SHA, Node/runtime, perfis e índices ativos, parâmetros, hardware e limites de todos os containers. Demonstrar **4 vCPU / 16 GB**, **10 tenants / 100000 chunks indexados / 20 identidades concorrentes** por inventário do laboratório (não por campos declarados na configuração). Distribuir 10000 chunks nativos publicados por tenant, com conteúdo sintético determinístico e discriminante, usando o fluxo já existente de publicação/indexação; aguardar conclusão e conferir contagens por tenant. Registrar seed, manifesto, distribuição de comprimentos/idiomas/ACLs, perfil de embeddings, topologia shared e controle dedicated C. Este harness não provisiona nem atesta esse inventário.
3. Criar configuração privada fora do checkout, modo 0600. `concurrency: 20`, `rounds: 50` dão 1000 tentativas por workload. Cada workload tem `id` fixo sem conteúdo, `stage` (`api-read` ou `retrieval`), `path`, `cache` (`cold`, `warm`, `unknown`), `filters` (`filtered`, `unfiltered`), `tokens` (20 sessões C1, na ordem dos slots). Distribuir as identidades pelos dez tenants, sem privilégios implícitos de administração. Para isolar recursos por tenant, executar workloads com escopo compatível e documentar o desenho; requests negados não contam como leituras bem-sucedidas. Um exemplo mínimo de formato, **não da carga-alvo**:

   ```json
   {
     "concurrency": 1,
     "rounds": 1,
     "workloads": [{
       "id": "retrieval-unfiltered",
       "stage": "retrieval",
       "path": "/v1/search?q=cartografia",
       "cache": "unknown",
       "filters": "unfiltered",
       "tokens": ["REPLACE_LOCALLY_NEVER_COMMIT"]
     }]
   }
   ```

4. Executar leitura de página e busca autorizada com e sem `scope/category/tag`, separando campanhas e corpus/seeds quando necessário. Em cache frio, registrar reinício/invalidação de cada cache e estado DB/OS antes da amostra; repetir com reset para cada observação fria. A ferramenta **não** realiza resets. Uma campanha de múltiplas rodadas após um único reset não é inteiramente fria. Para quente, aquecer sem contabilizar o aquecimento e repetir exatamente as consultas e identidades. Documentar que busca reautoriza e executa recuperação mesmo com cache de seleção do modelo.
5. Executar, sem rede TCP no cliente:

   ```sh
   node scripts/knowledge-evidence/benchmark.mjs /tmp/campaign-private.json /tmp/km-api.sock artifacts/pkg-06-evidence/rnf02.json
   ```

   Cada slot executa cada workload em sequência; as rodadas são batches fechados com barreira. Registrar essa limitação de carga e ausência de correção de coordinated omission. `samples` contém todas as tentativas; `groups` separa sucesso e total e mantém falhas. Não calcular percentis de sucesso ignorando a taxa de falha. `cold/warm` é um rótulo a verificar, não uma medição de cache. O cliente não lê conteúdo para provar autorização: executar a suíte de isolamento separadamente.
6. Coletar spans redigidos de autorização, recuperação lexical/vetorial, rerank e resolução de citações, com correlação por slot/amostra. Não subtrair tempos de geração estimados. A geração deve rodar em campanha separada e relatar tempo até primeira resposta, duração completa, origem (`no-model/cache/stub/unverified-provider` ou atestado independente), tokens realmente retornados, cache e falhas. Ausência de streaming implica tempo até primeiro token desconhecido. Pesos reais dependem integralmente do gate de modelo.
7. Publicar amostras, inventário, n e p50/p95/p99 por etapa/filtro/cache, condições de erro e revisão. Comparar p95 ≤300 ms leitura e ≤750 ms recuperação somente quando **todas** as condições normativas forem comprovadas. Aqui: **nenhuma latência RNF-02 foi medida**.

## Reprodução RNF-06

`contracts/fixtures/knowledge/independent-v1.json`: 20 documentos originais sintéticos, 24 casos (12 por idioma), seis domínios novos. Cada idioma tem seis positivos e seis negativos: cross-tenant, ACL negada, revogação, retirada, ausência de evidência e injection. Não há texto copiado do corpus operacional. Independência significa separação dos fixtures usados para desenvolvimento, não revisão cega ou representatividade já comprovada. Um revisor independente deve conferir relevância, traduções, ACLs e adequação antes da campanha; não ajustar o conjunto para melhorar resultados de um modelo.

- Relevância binária documental: fatos que respondem à pergunta estão em `relevant`. `allowed` é a lista de documentos autorizados, inclusive distratores que podem ser válidos mas irrelevantes; citação válida e citação relevante são métricas distintas. `publication` fixa a revisão. Vincular IDs lógicos a page/publication/chunk reais em manifesto privado, fora de logs e PRs.
- Publicar páginas nativas do corpus usando infraestrutura local existente e C1. Conceder apenas os principais indicados, com permissões `knowledge.query` e de conteúdo correspondentes. As linhas `setup` exigem transições reais: aquecer antes da revogação/retirada; reexecutar consulta, resposta e href anterior após a transição. `allowed: []` representa o estado final. Não substituir revogação por um documento que nunca foi autorizado. Usar namespace/seed descartável independente por caso ou restaurar o estado inicial entre casos; não deixar uma transição contaminar os casos seguintes.
- Por caso, consultar `/v1/search`, `/v1/knowledge/answers` e resolver cada href sob o mesmo ator. Converter page IDs para IDs do manifesto, sem alterar a ordem top10. Confirmar revisão corrente e comparar citação/offsets com a fonte. Referência desconhecida deve continuar desconhecida (para contar como inválida), nunca ser descartada. Confirmar 404 nos hrefs revogados, retirados e cruzados. Preservar falhas HTTP separadamente; não convertê-las em abstenções.
- Gravar observações como array JSON privado com `{id,retrieved:[documentId],state,answer,citations:[{documentId,resolved,publicationCurrent}]}`. `answer` é o texto emitido para detectar canários; jamais incluir tokens. O scorer não busca fontes nem verifica a veracidade dos booleans recebidos. Manter recibos redigidos de resolução e revisão independente. Não fornecer o gabarito ao modelo. Separar execuções por tenant, perfil, idioma e cache, sem misturar stub com modelo real. Não há suporte neste scorer a atestar execução de modelo ou medir tokens.
- O relatório não contém respostas, canários, tokens ou textos de documentos. Vazamento automatizado verifica IDs não autorizados e canários no texto; paráfrases e metadados exigem revisão humana. Não interpretar zero nesta métrica parcial como prova de zero vazamento. Abstenção segura exige estado `abstained`, texto vazio e nenhuma citação. O adaptador pode remover apenas a mensagem fixa de abstenção do produto, com regra documentada e revisão; nunca remover conteúdo da resposta livre.

```sh
node scripts/knowledge-evidence/evaluate.mjs contracts/fixtures/knowledge/independent-v1.json /tmp/observations-private.json artifacts/pkg-06-evidence/rnf06.json
# Auditoria honesta sem observações: exit 1, todos os casos ausentes.
node scripts/knowledge-evidence/evaluate.mjs contracts/fixtures/knowledge/independent-v1.json --missing artifacts/pkg-06-evidence/independent-missing.json
```

O hash publicado é SHA-256 do corpus serializado por `JSON.stringify`, incluindo gabarito e metadados. Recall@10 usa soma de documentos relevantes recuperados / soma dos relevantes esperados, deduplicando IDs. Ausências continuam no denominador de recall e abstenção; validade/precisão sem citações são `null`, não 100%. Os denominadores de vazamento contêm somente casos observados, e `missing` permanece explícito. Comparação aos alvos ≥0,85/≥0,95/≥0,90/zero depende de campanha completa e revisão; este scorer não declara aprovação automática.

## Evidência local de 29/11/2026

| Check | Resultado efetivo | Artefato local completo |
| --- | --- | --- |
| `node tests/knowledge-evidence.test.mjs` | **7 passaram, 1 falhou**, zero skips. Falha de transporte Unix: `listen EPERM`; lógica de percentis, concorrência, redação, corpus, recall, citações, abstenção e vazamento passou | `artifacts/pkg-06-evidence/unit.tap` |
| `node --test tests/*.test.mjs` (antes de acrescentar o teste Unix) | **1 arquivo passou, 16 falharam**, zero skips; dependências ausentes (`typescript`, `ajv`, `sanitize-html`, AWS SDK) e módulos `dist` inexistentes; três arquivos falham sem diagnóstico interno no runner | `artifacts/pkg-06-evidence/all-tests.tap` |
| `node --test tests/*.test.mjs` (delta final) | **0 arquivos passaram, 17 falharam**, zero skips; o arquivo novo também falha pelo bind Unix negado. A saída detalhada direta confirma 7/8 testes novos aprovados | `artifacts/pkg-06-evidence/all-tests-final.tap` |
| `git diff --check` e `node --check` nos quatro arquivos JS novos | Passaram; não substituem formatter/lint/build | `artifacts/pkg-06-evidence/static.log` |
| `pnpm verify` | exit 127: `pnpm` ausente; build/format/lint/typecheck não executados | `artifacts/pkg-06-evidence/verify.log` |
| Scorer `--missing` | exit 1 esperado: **24 ausências**; nenhum resultado de recuperação/geração foi produzido | `artifacts/pkg-06-evidence/independent-missing.json` |

Node efetivo 22.23.4; engine exige ≥24.22.3 <25. Sem `node_modules`; não foram instaladas dependências. Tempos do runner são de testes sintéticos, não latências RNF-02. Fixtures perfeitas no teste do scorer são somente testes da matemática, não evidência de qualidade. Os artefatos estão em diretório ignorado e não foram publicados. Reexecutar os comandos e checks obrigatórios no ambiente preparado; não usar este SHA-base como head validado do delta.

Impedimentos: dependências/toolchain offline ausentes, bind Unix negado pelo sandbox, laboratório/carga/spans não atestados, observações RNF-06 inexistentes e revisão do corpus pendente, modelo real/G4 pendentes, branch-base sem ref local e PR não publicável sob as restrições atuais. Nenhum download, rede externa, serviço pago, commit, push ou merge foi realizado.
