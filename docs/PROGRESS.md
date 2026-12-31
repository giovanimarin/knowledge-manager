# Acompanhamento do projeto

Baseline: PR #4 integrado em 63a0a98d; PKG-01 integrado via PR #5 em f6fcf69715ebf26a81d4e51961c0c28aecb639e4. Escopo integral mantido. Definição funcional 60/60; especificação baseline aceita; implementação 4/18 pacotes aceitos. PKG-01, PKG-02, PKG-03 e PKG-04 concluídos; PKG-05 é o próximo pacote.

## Método

Atualizar em cada PR: pacote, marco, tarefa/subtarefa, estado (pendente, em execução, bloqueado, em validação, concluído), evidência por commit/teste, pendências e próximo passo. Não inferir progresso de código escrito. Concluído exige evidência e aceite aplicável. Percentual do pacote ponderado por marcos e fração de subtarefas verificadas; pesos iniciais PKG-01 22/28/28/22, revisáveis explicitamente. Percentual global de pacotes aceitos separado de esforço ponderado e de prontidão comercial. Gates sandbox/produção pendentes não contam como comprovados. Registrar tempo real quando disponível, sem inventar horas. Manter roadmap e escopo normativo intactos.

## Pacotes

PKG-00 e 00B aceitos documentalmente. PKG-01 concluído e integrado; PKG-02 concluído e integrado; PKG-03 concluído e integrado; PKG-04 concluído e integrado; PKG-05 autorizado para planejamento e implementação; PKG-06 autorizado pelo gate parcial; PKG-07,08,09,10,11,11S,12,12B,13,13S,14,15 pendentes.

## PKG-01 — acompanhamento de implementação

Contratos publicados antes do código. O percentual global de pacotes aceitos é 1/18 após revisão e prova dos gates obrigatórios. A decomposição e os pesos originais foram mantidos.

### M01 — Estrutura (22%)

- [x] M01.01 Contratos instalação/smoke/readiness/restore — **concluído**. Contrato C10 publicado inicialmente em `b6a7fd2`, reaplicado em `0f4a4de` sobre main. OpenAPI e exemplos aprovados pelo teste local.
- [x] M01.02 Monorepo pnpm — **concluído**. Lockfile congelado instalado em worktree limpo em 10,3 s.
- [x] M01.03 Versões e dependências — **concluído**. Node 24.22.3, pnpm 11.25.0, versões fixas e 308 entradas verificadas da lockfile.
- [x] M01.04 Web — **concluído**. Build React e dois cenários Playwright passaram no Compose.
- [x] M01.05 API — **concluído**. API NestJS respondeu ao smoke via web com contrato 200/503.
- [x] M01.06 Workers — **concluído**. Worker BullMQ gravou um recibo para duas entregas da mesma operação e rejeitou payload inválido.
- [x] M01.07 Módulos/interfaces — **concluído**. Porta de storage e entry point compartilhado verificados no teste de arquitetura.
- [x] M01.08 TS strict — **concluído**. Typecheck estrito passou nos quatro workspaces executáveis/biblioteca.
- [x] M01.09 Lint/format — **concluído**. ESLint e Prettier passaram em `pnpm verify`.
- [x] M01.10 Regras imports — **concluído**. Teste de fronteiras AST passou em `pnpm verify`.

### M02 — Infraestrutura (28%)

- [x] M02.01 Dockerfiles/imagens — **concluído**. Worktree limpo compilou imagens pinadas e extensão pgvector com tarball SHA-256.
- [x] M02.02 Compose — **concluído**. Compose iniciou o projeto limpo e topologias separadas de restore; rede interna e ingress web sem NAT confirmados.
- [x] M02.03 PostgreSQL — **concluído**. PostgreSQL 17.10 saudável, indisponibilidade real e recuperação observadas.
- [x] M02.04 pgvector — **concluído**. Operador vetorial verificado por readiness com o papel de runtime.
- [x] M02.05 Redis — **concluído**. Fila real restaurou processamento após reiniciar e limpar Redis de laboratório.
- [x] M02.06 Storage — **concluído**. Teste de storage passou e bytes/checksums foram confirmados no volume restaurado.
- [x] M02.07 Configuração segura — **concluído**. Segredos gerados localmente, runtime não-root e portas de dados internas. Smoke confirma papéis restritos.
- [x] M02.08 Migrations/papéis — **concluído**. Migração, rollback e reaplicação reais. Fixture RLS A/B, escopo ausente, escrita cruzada e tentativa DDL verificadas.
- [x] M02.09 Health/readiness — **concluído**. HTTP readiness 200 → 503 → 200 na queda do banco, com liveness 200. Redis indisponível também bloqueia readiness.
- [x] M02.10 Comunicação — **concluído**. Smoke via web → API → dependências e worker → fila/DB. Só web exposta em loopback.

### M03 — CI e qualidade (28%)

- [x] M03.01 Actions — **concluído**. Três jobs nomeados no GitHub Actions. [Execução do head 36674ce](https://github.com/giovanimarin/knowledge-manager/actions/runs/45907172008).
- [x] M03.02 Checks obrigatórios/permissões — **concluído**. A API listou os três checks obrigatórios do ruleset Main Protection (28200918) em `main`. O PR descartável #6 teve uma reprovação intencional e dois checks aprovados. O GitHub informou `mergeable_state: blocked` com `mergeable: true` e o PR fora de rascunho. [Evidência da API](https://github.com/giovanimarin/knowledge-manager/actions/runs/45913390185/job/140227491293).
- [x] M03.03 Build/lint/tipos — **concluído**. Build, lint, format e tipos passaram localmente.
- [x] M03.04 Unit — **concluído**. Cinco testes de Node passaram em 2,195 s, sem skips.
- [x] M03.05 Integração/contratos — **concluído**. OpenAPI/AJV, fila, REST, migrations e RLS sintética verificados. Colaboração/WS de produto segue o plano aprovado.
- [x] M03.06 Arquitetura — **concluído**. Limites entre workspaces verificados pelo teste AST.
- [x] M03.07 Smoke E2E — **concluído**. Dois cenários Playwright em 1,5 s no Actions e 4,6 s no checkout local; API real e apresentação da falha.
- [x] M03.08 Scanners — **concluído**. Auditoria npm sem vulnerabilidades conhecidas. Trivy encontrou 0 achados de segredo e 0 críticos nas quatro imagens revisadas.
- [x] M03.09 Licenças/SBOM — **concluído**. Política npm e inventário de licenças passaram. Cinco SBOMs CycloneDX foram gerados para workspace e quatro imagens.
- [x] M03.10 Relatórios/evidências — **concluído**. Esta trilha registra evidências locais e o resultado por commit. [Workflow e artefatos](https://github.com/giovanimarin/knowledge-manager/actions/runs/45907172008).

### M04 — Operação (22%)

- [x] M04.01 Setup/start — **concluído**. Setup limpo, subida, smoke e reinício de dependências verificados com Compose real.
- [x] M04.02 Stop/migrations — **concluído**. Stop e up/down/up da migração comprovados no projeto descartável.
- [x] M04.03 Backup consistente — **concluído**. Pausa dos escritores e snapshot DB/storage verificados. Backup com retomada em 10 s.
- [x] M04.04 Restore descartável — **concluído**. Restore em projeto novo, smoke e reabertura em 13 s.
- [x] M04.05 Integridade/checksums — **concluído**. Manifesto, objetos, vínculos, recibos e checksum de migração conferidos após restore.
- [x] M04.06 Falha restore/bloqueio — **concluído**. Backup incompleto recusado e setup posterior manteve a aplicação indisponível.
- [x] M04.07 OTel — **concluído**. Teste recebeu span OTLP HTTP real em servidor local, sem atributos sensíveis.
- [x] M04.08 Benchmark/recuperação — **concluído**. 100 requests concorrência 5: p50 7.13 ms, p95 15.56 ms, p99 49.85 ms. Mesmos registros recuperados no ensaio sintético.
- [x] M04.09 Checkout limpo sem serviços pagos — **concluído**. Worktree sem alterações antes do teste. Serviços locais e fixtures, sem credenciais externas ou APIs pagas.
- [x] M04.10 Documentação/aceite — **concluído**. Runbook publicado, proteção de `main` comprovada por PR #6, três checks aprovados no head `58bc95c` [execução final](https://github.com/giovanimarin/knowledge-manager/actions/runs/45923608409), revisão final registrada e PR #5 integrado à `main` no commit `f6fcf69715ebf26a81d4e51961c0c28aecb639e4`.

## Evidências e impedimentos

Validação ponderada **100%** (M01 10/10, M02 10/10, M03 10/10, M04 10/10). Esse percentual mede subtarefas verificadas e o aceite formal concluído. Pacotes de implementação aceitos: **1/18 (5,6%)**; não representa percentual de esforço do produto nem prontidão comercial.

- [PR #5](https://github.com/giovanimarin/knowledge-manager/pull/5) · [contrato C10](packages/PKG-01-contracts.md) · [runbook](packages/PKG-01-runbook.md) · [licenças](licensing/foundation.md).
- Implementação inicial `54960bc`; runtime exercitado no checkout local em `05cf26b`; workflow revisado em `36674ce`. A execução integral de `scripts/integration.sh` no Actions confirmou setup, falhas reais, restore válido e falha fechada. No checkout limpo local, a instalação do lockfile levou 10,3 s e o teste integral de Compose terminou com código 0 em 4 min 34,732 s. Nesse ensaio, o backup com retomada levou 30 s, o restore levou 95 s e 100 requests de readiness com concorrência 5 tiveram p50 14,75 ms, p95 78,48 ms e p99 90,89 ms. Essas medições são do ambiente local de teste. Benchmarks de produto e SLOs permanecem futuros.
- CI registrou a primeira falha de TLS do APT em `fad89d8` e a restrição de leitura do bundle fora do checkout. O fix coloca o bundle público do runner dentro do checkout só para o BuildKit, sem alterar verificação TLS nem incorporá-lo à imagem. [Primeira execução](https://github.com/giovanimarin/knowledge-manager/actions/runs/45906872874) · [execução revisada](https://github.com/giovanimarin/knowledge-manager/actions/runs/45907172008). [Smoke e relatórios](https://github.com/giovanimarin/knowledge-manager/actions/runs/45907172008/artifacts/15158302952) · [Auditoria e SBOM](https://github.com/giovanimarin/knowledge-manager/actions/runs/45907172008/artifacts/15157939053).
- As rodadas locais corrigiram permissões rootless, compatibilidade OTLP, findings nas imagens-base, ligação musl da extensão pgvector e o tratamento de desconexões ociosas do banco. Nenhuma supressão de teste ou aviso crítico foi usada.
- **Proteção de main comprovada.** O mantenedor ativou Main Protection. No PR de teste #6, head `d623cbc`, os cinco testes de Node passaram antes da etapa deliberadamente reprovada em `Foundation / verify`. `Foundation / clean smoke` e `Foundation / audit and SBOM` passaram. O observador, com permissões somente de leitura, confirmou os três checks obrigatórios do ruleset e o estado `blocked` sem conflito. O PR #6 foi fechado sem merge. [PR de teste](https://github.com/giovanimarin/knowledge-manager/pull/6) · [Checks](https://github.com/giovanimarin/knowledge-manager/actions/runs/45913390185) · [Resposta da API](https://github.com/giovanimarin/knowledge-manager/actions/runs/45913390185/job/140227491293).
- As 60 decisões e os documentos normativos de produto/arquitetura foram comparados com `main` e permanecem intactos. Nenhum serviço pago foi contratado, e sandboxes e produção seguem os pacotes responsáveis.

## Encerramento formal PKG-01

- PR #5 integrado via squash à main no commit `f6fcf69715ebf26a81d4e51961c0c28aecb639e4`. Head de aceite `58bc95cb513f9dd218feca68dcd21511a114aa62`.
- Os três jobs finais passaram na [execução 45923608409](https://github.com/giovanimarin/knowledge-manager/actions/runs/45923608409), com artefatos de smoke e auditoria. Revisão final registrada no PR #5.
- Ruleset `Main Protection` (`28200918`) verificado ativo e exigindo os três checks, branch atualizada, pull request e sem bypass. PR descartável #6 comprovou bloqueio com verify vermelho e `mergeable_state: blocked`, encerrado sem merge.
- Marco M01/M02/M03/M04 e 40/40 subtarefas aceitos. Próximo: PKG-02, com isolamento real shared A/B, dedicated C, sessões/MFA, papéis, RLS e topologias executáveis. Pacotes futuros mantêm seus gates independentes de integração, sandbox e produção.

## PKG-02 — plano inicial

Estimativa de 128–208 h, conforme roadmap. Os pesos totalizam 100%. A fração validada de subtarefas de cada linha pondera o progresso do pacote. A revisão e os gates continuam obrigatórios. Inicialmente nenhuma subtarefa de implementação está comprovada.

| Marco                     | Peso | Estimativa | Tarefas e subtarefas                                                                                                                                       | Aceite                                                                                                                     |
| ------------------------- | ---- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| I1 Contratos e isolamento | 25%  | 32–52 h    | I1.1 contratos C1/U2 e negativos; I1.2 migração versionada, papéis e FKs; I1.3 contexto RLS transacional; I1.4 auditoria e revogação duráveis              | A/B no mesmo banco e C dedicado. Ausência de contexto nega, escrita transversal falha, auditoria não se altera em runtime. |
| I2 Identidade e sessão    | 30%  | 38–62 h    | I2.1 bootstrap e convites/membership; I2.2 local/Argon2id, limites e recuperação; I2.3 TOTP, códigos e step-up; I2.4 rotação, expiração, logout, revogação | Provar uso único, replay, política de senha, isolamento por organização e troca explícita.                                 |
| I3 Autorização e serviços | 25%  | 32–52 h    | I3.1 papéis/grupos e administração; I3.2 RBAC/ABAC, herança e grants temporários; I3.3 API keys e client credentials; I3.4 delegação e introspecção        | Default deny, deny prioritário, tenant admin sem leitura implícita, delegação por interseção.                              |
| I4 Topologias e qualidade | 20%  | 26–42 h    | I4.1 C dedicado e shared A/B; I4.2 escala API/worker com leases e quotas; I4.3 testes HTTP/DB/UI e regressão PKG-01; I4.4 auditorias, runbook e aceite     | Evidência de ambientes reais locais, três checks, negativas entre stacks e teste concorrente.                              |

Federação externa, vínculos de canal, aplicação das ACLs aos dados de cada domínio, console de control plane completo e migração operacional permanecem nas fronteiras aprovadas dos pacotes responsáveis. [Mapa de decisão](specification/traceability.md) · [Contratos PKG-02](packages/PKG-02-contracts.md).

## PKG-02 — execução e evidências

O plano foi registrado no commit `636adc5`, antes da implementação. O [PR #8](https://github.com/giovanimarin/knowledge-manager/pull/8) inclui o commit `cd51164` do PR #7, que foi fechado sem merge. O conteúdo do encerramento formal do PKG-01 foi preservado. Os três checks do PR #7 passaram na [execução 45924055966](https://github.com/giovanimarin/knowledge-manager/actions/runs/45924055966). O aceite do PKG-02 é separado do aceite já registrado do PKG-01.

| Marco | Subtarefas verificadas | Evidência e pendências                                                                                                                                                                                                                                                                                                                                                                                          |
| ----- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1    | I1.1–I1.4              | Contratos OpenAPI e Problem Details, RLS/DDL com papel de runtime, FKs compostas, auditoria e revogação. Implementação `f83a8f9`; suspensão de identidade após restauro e rollback independente `1cbb5ec`.                                                                                                                                                                                                      |
| I2    | I2.1–I2.4              | Bootstrap, convites, senhas Argon2id, limites, MFA e códigos de recuperação, rotatividade e reuso, revogação ativa e troca de empresa. [Roteiro de operação](packages/PKG-02-runbook.md).                                                                                                                                                                                                                       |
| I3    | I3.1–I3.4              | Papéis e grupos, herança, negação prioritária, administração sem privilégio implícito de conteúdo, chaves de API e delegação testadas com tokens e banco reais. Reforços `7f2d251`.                                                                                                                                                                                                                             |
| I4    | I4.1 e I4.3            | Shared A/B e dedicado C, bloqueio entre stacks, regressão de inicialização limpa, falhas do banco e Redis, backup, restore e migrações; instalação dedicada de organização única em `62e9fea` e saída estruturada em `e11db06`.                                                                                                                                                                                 |
| I4    | I4.2 e I4.4 concluídas | `0bf5f46` aplica limites e leases no worker. O Actions comprovou duas réplicas, dois tenants simultâneos, isolamento de quotas, pico global, renovação, expiração, recuperação, retry e nenhum efeito duplicado. Os três checks do commit passaram, incluindo regressão do PKG-01 e isolamento shared/dedicated. Revisão final realizada, PR #8 integrado no commit `bbe7d08f2a05dca3fe5a42fd2d33cdd6747cd7a0`. |

Validação ponderada registrada **100%** (I1 4/4, I2 4/4, I3 4/4, I4 4/4). Pacotes aceitos **2/18 (11,1%)**. A primeira rodada integrada passou pelos três checks em `f83a8f9`. O replay de prova de MFA, o bloqueio após restore e o provisionamento dedicado foram refinados nas rodadas seguintes. [Primeira execução](https://github.com/giovanimarin/knowledge-manager/actions/runs/45925880256) · [Execução do código após os refinamentos](https://github.com/giovanimarin/knowledge-manager/actions/runs/45926503444).

A tentativa de repetir toda a instalação no runner local foi interrompida por falta de espaço no armazenamento Docker. A validação Compose completa segue no GitHub Actions, em instalações descartáveis. Gates de sandbox e rollout continuam vinculados aos pacotes definidos no roadmap.

### Evidência da revisão técnica I4.2 e I4.4

- Duas réplicas processaram A e B simultaneamente. Picos reais de **1** job para A, **2** para B e **3** na stack. A segunda admissão de A ocorreu após **6.981,42 ms**, acima da janela de 6.500 ms. B completou quatro jobs enquanto A ainda aguardava a segunda admissão.
- Lease inicial de 3 s renovado durante job de 4,6 s. Após matar a réplica proprietária, B continuou e A voltou a concluir em **6.946 ms**, medidos da queda até o recibo. O token anterior foi recusado após a retomada. Falha transacional explícita na primeira tentativa, sucesso no retry e zero efeitos duplicados.
- Os três checks obrigatórios passaram no head de implementação `0bf5f46`. No smoke limpo, o Playwright passou 3/3 em 2,0 s, o backup levou 10 s e a restauração 14 s. O teste incluiu regressão de PKG-01 e os negativos multiempresa. A suíte revisada em `3664233` também acrescenta negativo do worker dedicado e teste unitário do contrato. O `pnpm verify` local nessa revisão executou oito testes em 2,189 s, todos aprovados. [Execução do código](https://github.com/giovanimarin/knowledge-manager/actions/runs/45928682541) · [Logs e worker-metrics.json](https://github.com/giovanimarin/knowledge-manager/actions/runs/45928682541/artifacts/15167797503) · [Execução com teste dedicado](https://github.com/giovanimarin/knowledge-manager/actions/runs/45928853423).

## Encerramento formal PKG-02

- PR #8 aceito tecnicamente e integrado à main em `bbe7d08f2a05dca3fe5a42fd2d33cdd6747cd7a0`; head de aceite `460071e64cc95f0a51ad90dcda95862157a43c47`.
- I1–I4 concluídos, 16/16 subtarefas verificadas, 100% no nível do pacote; CI obrigatório 3/3 verde na [execução 45929121586](https://github.com/giovanimarin/knowledge-manager/actions/runs/45929121586), incluindo regressão do PKG-01, shared A/B e dedicated C, concorrência worker/leases e negativos.
- Progresso geral por pacotes aceitos: **2/18 (11,1%)**. Não é percentual de esforço, cobertura total do produto ou prontidão comercial.
- Próximo PKG-03: organizar espaço, árvore, conteúdo, anexos, metadados, comentários, busca textual e segurança da wiki. Planejar marcos/subtarefas e publicar contratos/fixtures antes de implementar; integrar testes de regressão PKG-01/02. Não reabrir nem reduzir o escopo aprovado.

## PKG-03 — plano de implementação

Estimativa de 128–216 h do roadmap. O peso de cada marco é distribuído igualmente entre suas quatro subtarefas. Validação inicial 0/16. Aceite do pacote depende de revisão e dos gates aplicáveis.

| Marco e peso                                 | Estimativa | Subtarefas e critérios verificáveis                                                                                                                                                                                                                                                                         |
| -------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W1 Espaços, acl e árvore · 30%               | 38–64 h    | W1.1 espaços e participação múltipla com negação padrão; W1.2 documentos e navegação multinível com IDs estáveis; W1.3 mover/duplicar sem ciclos nem mutação parcial e com verificação de origem/destino; W1.4 revogação ativa e isolamento A/B/C, inclusive em resultados derivados.                       |
| W2 Interação e recuperação de conteúdo · 25% | 32–54 h    | W2.1 threads ancoradas/gerais com histórico, resolução e menções autorizadas; W2.2 metadados por espaço, responsáveis, classificação e filtros; W2.3 backlinks, tipos, links quebrados e exploração autorizada; W2.4 busca textual com filtros e sem snippets ou contagens de documentos negados.           |
| W3 Arquivos e ciclo de vida · 30%            | 38–66 h    | W3.1 anexos e limites por empresa com validação, scan, visualização e download autorizado; W3.2 importação/exportação no escopo C3 com fixtures de fidelidade e manifesto de perdas; W3.3 templates com revisões independentes; W3.4 exclusão e restauração da subárvore/espaço, retenção e purga auditada. |
| W4 Experiência e evidência · 15%             | 20–32 h    | W4.1 interface U3/U4 acessível e sem metadados negados; W4.2 contrato e integração reais com negativos por operação; W4.3 regressão 01/02 e três checks; W4.4 relatório com artefatos e medições G1/G2/G3 aplicáveis.                                                                                       |

[Contratos e fixtures](packages/PKG-03-contracts.md) · [Matriz normativa](specification/traceability.md)

## PKG-03 — execução parcial e evidências

O PR #9 foi integrado em `25d1614` após os três checks do head aprovado passarem. O plano e as fixtures da wiki foram publicados em `d0ecfd3`, antes de `9e53159`. O [PR #10](https://github.com/giovanimarin/knowledge-manager/pull/10) concentra a implementação e suas validações. [Checks do PR #9](https://github.com/giovanimarin/knowledge-manager/actions/runs/45936011199)

| Marco | Subtarefas com aceite comprovado | Evidências e pendências                                                                                                                                                                                                                                                  |
| ----- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| W1    | W1.1–W1.3                        | Integração de espaços, múltiplos escopos, árvore, negação sem grant, ciclo e duplicação/movimento. W1.4 aguardava a prova C dedicada na rodada de referência.                                                                                                            |
| W2    | W2.3–W2.4                        | Backlinks, links quebrados e ocultos, busca pt/en e negativos por autorização. Menções autorizadas e configuração de esquema foram acrescentadas posteriormente. Faltam testes de âncora órfã com blocos e evidência de cobertura de todos os filtros.                   |
| W3    | W3.3                             | Template versionado confirmado em REST, com páginas antigas preservadas. Quarentena passou, mas W3.1/W3.2 aguardam scan real, armazenamento privado e conversões/fidelidade. W3.4 tem restauração comprovada; a cobertura de purga e retenção requer a rodada posterior. |
| W4    | W4.3                             | Três checks, quatro cenários Playwright, regressões PKG-01/02 e auditoria/SBOM na rodada de referência. A cobertura de U3/U4, contratos e relatório G3 integral permanece aberta.                                                                                        |

Validação ponderada na rodada de referência **46,25%** (W1 3/4, W2 2/4, W3 1/4, W4 1/4). Pacotes aceitos **2/18**. A aprovação técnica do pacote foi concluída no head `6d5c293` e PR #10 integrado em `d11dadf`.

- Head `cf76cd4`: os três checks passaram e quatro cenários Playwright concluíram em **3,3 s**. Busca textual com 15 requisições por cenário: filtrada p50 **15,42 ms** / p95 **24,12 ms**; sem filtro p50 **29,80 ms** / p95 **56,70 ms**. Medições em fixtures Compose do CI. [Execução](https://github.com/giovanimarin/knowledge-manager/actions/runs/45995895935) · [Artefatos de integração](https://github.com/giovanimarin/knowledge-manager/actions/runs/45995895935/artifacts/15196685328)
- O check de smoke da rodada `0c4463f` falhou no cenário negativo da purga porque o login usado ainda tinha step-up da matrícula. O ajuste `e9f4f71` zera a elevação antes da negação esperada e a prepara explicitamente para a purga autorizada. Nenhum teste foi omitido. [Falha da fixture](https://github.com/giovanimarin/knowledge-manager/actions/runs/45996201070)
- [Contrato e roteiro](packages/PKG-03-contracts.md) registram a fronteira do que foi entregue e as lacunas a fechar. Os requisitos aprovados permanecem na matriz normativa.

### Revalidação do código

- Em `cca33a5`, os três checks passaram. O smoke confirmou leitura e escrita negadas entre C dedicado e o conteúdo shared, além de revogação em sessão ativa e isolamento de A/B. W1.4 concluída. O cenário de metadados verificou schema de espaço, edição e busca sob ACL. W2.2 concluída.
- Quatro cenários Playwright passaram em **3,6 s** com as regressões da fundação e identidade. O `pnpm verify` local executou **10 testes** sem falhas nem omissões. O benchmark filtrado mediu p50 **7,99 ms** e p95 **10,82 ms**, e o não filtrado p50 **16,41 ms** e p95 **18,94 ms**, com 15 requisições por cenário.
- Validação ponderada **60%** (W1 4/4, W2 3/4, W3 1/4, W4 1/4). Purga manual e tombstone foram testados; cobertura da retenção automática e reconciliação de backups ainda pendentes. O pacote foi posteriormente concluído e integrado, com **3/18** pacotes aceitos. [Três checks do código](https://github.com/giovanimarin/knowledge-manager/actions/runs/45997296503) · [Artefatos](https://github.com/giovanimarin/knowledge-manager/actions/runs/45997296503/artifacts/15196053824)

### Revisão técnica do PR #10

**Gates locais verificados 16/16 · 100% ponderado.** O aceite do mantenedor e os gates de sandbox permanecem distintos. Pacotes formalmente aceitos **3/18** após revisão e integração do PKG-03.

| Subtarefa      | Evidência de conclusão                                                                                                                                                                                                                                                                                                            |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W2.1           | `b090083`, `ab12516`, `01dc1e9`. IDs de bloco sobrevivem à reordenação, a remoção deixa a âncora identificável, e o teste cobre histórico, resolução, menções e revogação. O browser exercita a seleção da âncora e o histórico.                                                                                                  |
| W3.1           | `b090083`, `6c00cfc`, `5b2474a`. ClamAV **1.5.4** no runner descartável. Falha do daemon mantém quarentena, reanálise libera o arquivo limpo, a assinatura local bloqueia a amostra sintética, e ACL, checksum, quota e replay são exercitados. A v5 move novos bytes para o volume privado e a v6 vincula o upload ao principal. |
| W3.2           | `0064c28`, `fb51d45`, `6be9535`, `5b2474a`. Round trips Word/PDF/ZIP, HTML sanitizado, Markdown, referências e anexos de pacote Notion, pacote Confluence e manifestos de perdas. A fixture local não comprova interoperabilidade com os serviços externos.                                                                       |
| W3.4           | `a0aaf52`, `6be9535`. Restauração da subárvore e bytes, expiração da janela, auditoria da purga, tombstones e remoção física. Backup e restore passaram, com reconciliação de exclusões definitivas entre snapshots no PKG-14.                                                                                                    |
| W4.1/W4.2/W4.4 | `5b2474a`. Cinco cenários Playwright, incluindo U3 e U4 com negativa autenticada em outro espaço. Operações C2/C3 verificadas no contrato, integração e unitários. O relatório G3 registra filtros, busca, scan, ACL, formatos e retenção.                                                                                        |

Em `5b2474a`, os três checks passaram com as regressões 01/02 e isolamento shared/dedicated. O Playwright passou **5/5 em 4,1 s**. Backup em **10 s**, restauração em **15 s**. Com 15 requisições por cenário, busca filtrada p50 **18,06 ms** / p95 **22,80 ms** e sem filtro p50 **48,56 ms** / p95 **55,95 ms**. São medições em fixtures descartáveis. `pnpm verify` local executou 15 testes em **4,99 s**, sem omissões. [Run](https://github.com/giovanimarin/knowledge-manager/actions/runs/46002610298) · [Relatórios, G3 e ClamAV](https://github.com/giovanimarin/knowledge-manager/actions/runs/46002610298/artifacts/15198533115)

Rodadas intermediárias expuseram problemas de licença transitiva, advisories e fixtures U4. O npm foi atualizado, a expressão permissiva MIT + Zlib foi revisada para pako, e o contrato do seletor acessível e a resolução de caminhos de arquivos raiz foram corrigidos. O PDF usa um worker local limitado, sem dependência de binário externo na imagem. [Runbook](packages/PKG-03-runbook.md) · [Contrato e matriz por subcapacidade](packages/PKG-03-contracts.md)

## Encerramento formal PKG-03

- PR #10 revisado tecnicamente e integrado à main no commit `d11dadfb9e0288bacf97b7ab1e2ba1c9e4f0804d`; head aceito `6d5c29340b725ae10784d4503a0df64d9d009e78`.
- W1/W2/W3/W4 **16/16 subtarefas aceitas**, validação do pacote **100%**. [Actions final 46003384359](https://github.com/giovanimarin/knowledge-manager/actions/runs/46003384359): 3/3 checks obrigatórios verdes e artefatos vinculados ao head, 5 Playwright, regressões de PKG-01/PKG-02, shared A/B e dedicated C, ClamAV daemon real com assinatura sintética, isolamento, formatos e retenção.
- Pacotes aceitos **3/18 (16,7%)**. Isso não é medida de esforço completo do produto nem prontidão comercial.
- Limites dos gates posteriores mantidos: integração autenticada real com Confluence/Notion (sandbox/G4), OCR e indexação avançada PKG-05, reconciliação autoritativa de tombstones entre backups PKG-14. A assinatura sintética ClamAV usada no CI não comprova eficácia operacional da base de assinaturas de produção.
- **Próximo PKG-04:** editor rico/blocos e colaboração CRDT/WS real-time, versões/diffs, fluxos de revisão/publicação, ACL/revogação. Planejar marcos, pesos, subtarefas e contratos verificáveis antes de implementar. Regressões PKG-01 a 03 e gates G1/G3 obrigatórios. Escopo total aprovado preservado, sem contratação de serviços pagos.

## PKG-04 — plano de execução

Estimativa de 120–192 h conforme roadmap. Cada marco distribui igualmente o peso entre quatro subtarefas. Baseline 0/16 antes do código.

| Marco e peso                   | Estimativa | Subtarefas e critérios verificáveis                                                                                                                                                                                                                                 |
| ------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1 Editor e blocos · 25%       | 30–48 h    | E1.1 validar tipos/IDs de blocos e round-trip; E1.2 formatação, listas/checklists e tabelas; E1.3 links, imagens, Mermaid, código e callouts seguros; E1.4 atalhos Markdown/slash, autosave e UI acessível.                                                         |
| E2 Sessão e persistência · 35% | 42–67 h    | E2.1 WebSocket autenticado com sync/update/ACK durável; E2.2 CRDT converge com clientes concorrentes, reconexão e reinício; E2.3 presença/cursores efêmeros; E2.4 negar revogação ativa e acessos shared/dedicated antes de leitura ou gravação.                    |
| E3 Versões e publicação · 30%  | 36–58 h    | E3.1 histórico com autor/data, diff e retenção; E3.2 restauração como revisão nova; E3.3 revisão de snapshot, responsável, revisores e aprovação conforme política do espaço; E3.4 publicação imutável, validade, arquivamento e evento durável sem expor rascunho. |
| E4 Evidência · 10%             | 12–19 h    | E4.1 contratos e negativos; E4.2 browser e WS multi-cliente; E4.3 regressões 01–03 e três checks; E4.4 relatório G1/G3 e runbook com limites comprovados.                                                                                                           |

[Contratos e fixtures do PKG-04](packages/PKG-04-contracts.md)

### Implementação e evidências do PKG-04

**Validação ponderada local e CI 100%, 16/16 subtarefas.** O PKG-04 foi aceito tecnicamente e integrado via PR #12. Pacotes formalmente aceitos: **4/18 (22,2%)**.

| Marco    | Subtarefas            | Evidência                                                                                                                                                                                                                                                                                             |
| -------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1 · 25% | E1.1–E1.4 verificadas | Fixtures de 10 tipos de bloco com IDs estáveis e negativos de tipo/URL. Chromium renderizou Mermaid, e duas sessões Playwright exerceram título, checklist, atalhos Markdown, sugestões slash, edição e autosave. `e6cae23`, `a50d409`, `013ee99`.                                                    |
| E2 · 35% | E2.1–E2.4 verificadas | Dois usuários WebSocket convergiram em texto concorrente. PostgreSQL guarda snapshot, revisão e recibo antes do ACK. Presença/cursor, replay, reconexão, reinício real da API e revogação com sessão ativa exercitados. A/B shared e C dedicated tiveram negativas. `cdb6a4e`, `97daff3`.             |
| E3 · 30% | E3.1–E3.4 verificadas | Histórico, diff, restauração como revisão nova, retenção após 30 dias e preservação da revisão aprovada. Espaço restrito exigiu aprovação, outro ator não aprovou, snapshot publicado permaneceu imutável, e expiração retirada/aviso ficaram registrados no outbox. `cdb6a4e`, `9ceb67e`, `1fe5db5`. |
| E4 · 10% | E4.1–E4.4 verificadas | Contrato JSON e fixtures, 17 testes locais sem omissões, seis cenários Playwright, regressões PKG-01/02/03 e três checks verdes no head de código. Relatório G3 e runbook publicados.                                                                                                                 |

No commit `65270fc`, os seis cenários Playwright passaram em **7,1 s**. O smoke mediu **41 ms** para confirmar os dois updates, **43 ms** na reconexão, **7 ms** até a negação observada na tentativa após revogação e **3.607 ms** para reiniciar a API e recuperar o documento. Backup em **10 s** e restore em **15 s**. O `pnpm verify` local executou 17 testes em **5,29 s**. As latências são de um ensaio sintético. [Três checks](https://github.com/giovanimarin/knowledge-manager/actions/runs/46044892310) · [Smoke, Playwright e G3](https://github.com/giovanimarin/knowledge-manager/actions/runs/46044892310/artifacts/15221459518)

Rodadas anteriores detectaram importação dupla de Yjs no unitário, licenças transitivas no Mermaid 12 e uma regra de assets que rejeitava pontos em nomes de chunks. O teste usa o mesmo módulo ESM da API, a versão Mermaid 11 evita a dependência ELK e a regra de assets passou em 64 chunks e na renderização real. [Protocolo e fixtures](packages/PKG-04-contracts.md) · [Runbook](packages/PKG-04-runbook.md)

## Encerramento formal PKG-04

- PR #12 revisado tecnicamente e integrado à main em `040fb97acb6a7f724dbddec8b96dfc35d0b48243`; head de aceite `ff4124d090effa11e6cb0dc55162d69cd361a3d5`.
- E1/E2/E3/E4 completos; **16/16 subtarefas, validação ponderada 100%**. [GitHub Actions final 46045510041](https://github.com/giovanimarin/knowledge-manager/actions/runs/46045510041) confirmou os três checks obrigatórios; artefatos smoke e audit no head. O smoke registrou CRDT com dois clientes, replay/ACK idempotente, reconexão 44 ms, revogação 7 ms, reinício+sync 3.532 ms e 6/6 Playwright, com regressões 01–03 e isolamento shared/dedicated. Tempos são de fixture, não SLO.
- Retenção, avisos e vencimentos dependem de agendamento do operador via `scripts/local.sh editor-maintenance`, conforme runbook. Autenticação corporativa real, integrações downstream e escala/hardening de produção permanecem nos pacotes correspondentes.
- **Pacotes de implementação aceitos: 4/18 (22,2%)**; não equivale a percentual de esforço nem prontidão para produção. Próximo: **PKG-05**, ingestão de conhecimento, extração/conversão, filas, deduplicação, embeddings, conectores e seus testes de isolamento/qualidade. Decompor em marcos/subtarefas e publicar contratos/fixtures antes de implementar, preservar escopo completo e zero serviços pagos sem autorização.

## PKG-05 — plano de execução

Estimativa de 184–320 h do roadmap. Cada marco distribui seu peso igualmente entre quatro subtarefas. Estado inicial 0/16. A branch foi atualizada com o encerramento do PKG-04 integrado no commit `9864958f`.

| Marco e peso                        | Estimativa | Subtarefas e critérios verificáveis                                                                                                                                                                                                                                 |
| ----------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1 Fila e geração · 30%             | 55–96 h    | N1.1 capturar publicação/retirada com recibos; N1.2 ativar com CAS sob concorrência; N1.3 retry e reprocessamento seguro, incluindo crash; N1.4 remover derivados e negar leituras após revogação.                                                                  |
| N2 Conteúdo e vetores · 30%         | 55–96 h    | N2.1 extrair conteúdo limpo conforme política de formato; N2.2 normalizar e segmentar blocos/listas/tabelas/código com offsets e hierarquia; N2.3 deduplicar por hash dentro do tenant mantendo referências; N2.4 gerar embeddings com perfil e verificar pgvector. |
| N3 Conectores e sincronização · 30% | 55–96 h    | N3.1 conexões locais wiki/uploads/crawler/REST; N3.2 adaptadores GitHub/GitLab/Bitbucket; N3.3 adaptadores Drive/SharePoint/OneDrive/Confluence/Notion; N3.4 S3/GCS, cursor incremental, exclusões, limites e ACL de origem.                                        |
| N4 Evidência · 10%                  | 19–32 h    | N4.1 contratos/fixtures positivas e negativas; N4.2 integração local e isolamento A/B/C; N4.3 regressões 01–04 e três checks; N4.4 evidências G1/G3 e status G4 por provedor.                                                                                       |

[Contratos e plano de testes](packages/PKG-05-contracts.md)

### Implementação e evidências do PKG-05

**Rodada anterior à revisão técnica. Validação ponderada de 70% em 12/16 subtarefas.** Os pesos medem os critérios comprovados na rodada registrada abaixo.

| Marco      | Aceite comprovado | Evidências e pendências                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1 · 30/30 | N1.1–N1.4         | Publicação e retirada com recibos duráveis, CAS, reprocessamento concorrente, retry após falha injetada e reinício real do worker. Leitura revalida a ACL e a revogação de origem impede restauração por lixeira. `2f45c16`, `26ebe96`, `4659c7c`, `117a3d8`.                                                                                                                                                                            |
| N2 · 15/30 | N2.2–N2.3         | Blocos, tabelas, offsets e deduplicação por hash com referência à origem. N2.1 parcial com PDF textual, OOXML, texto/CSV/Markdown e OCR de imagem com Tesseract em português/inglês. Faltam fixtures para PDF digitalizado e extensões Office legadas. N2.4 parcial com vetor lexical real em pgvector e fixture de Ollama. Faltam a execução de modelo semântico real e perfis versionados por tenant. `f6fe0b0`, `6140bcf`, `480c8f3`. |
| N3 · 15/30 | N3.1–N3.2         | Crawler e servidor HTTP locais, lotes REST, exclusão, quarentena e protocolos Git com fixtures HTTP. N3.3–N3.4 parciais com fixtures dos adaptadores cloud e object storage. Faltam cursores nativos persistidos, credenciais por tenant, mapeamento das ACLs dos provedores, webhooks e ensaios autenticados G4. `790ae5d`, `feecd1f`, `4c73364`, `8332f68`.                                                                            |
| N4 · 10/10 | N4.1–N4.4         | Contratos e fixtures publicados antes do código em `cc3ee7e`. Integração local com negativas shared/dedicated e regressões PKG-01 a PKG-04. Relatórios locais e de CI publicados. O estado de G4 está registrado como pendente para os provedores.                                                                                                                                                                                       |

No head `66acc73`, passaram **3/3 checks obrigatórios**. O verify local executou **27 testes em 6,07 s**, sem falhas ou omissões. O smoke registrou **5.574 ms** para recuperar a ingestão no cenário de retry/reinício, **15 segmentos ativos** e **quatro pedidos simultâneos de reprocessamento**. O Tesseract **5.5.0** executou a fixture via socket privado. Os seis cenários Playwright passaram em **6,6 s** e o backup concluiu em **11 s**. O clean smoke também verificou restauração e rejeição de backup incompleto. As métricas descrevem o ambiente descartável do CI. [Três checks](https://github.com/giovanimarin/knowledge-manager/actions/runs/46049894119) · [Smoke e G3](https://github.com/giovanimarin/knowledge-manager/actions/runs/46049894119/artifacts/15223533674) · [Auditoria e SBOM](https://github.com/giovanimarin/knowledge-manager/actions/runs/46049894119/artifacts/15225015020)

O ensaio anterior expôs uma fixture de lixeira ambígua e uma dependência nativa com vulnerabilidade crítica na imagem. A fixture de ingestão passou para um espaço próprio. A auditoria permaneceu obrigatória. Mermaid e KaTeX foram atualizados, e o Tesseract passou a rodar sob um processo local separado. [Runbook](packages/PKG-05-runbook.md)

### Resposta à revisão técnica do PR #14

**85% ponderado e 14/16 subtarefas com evidência de aceite local.** N1 30/30, N2 30/30, N3 15/30, N4 10/10. O PR permanece em rascunho com N3.3 e N3.4 abertas. O registro de fechamento do PKG-04 vem da main em `9864958f`, integrado à branch do PR por `e745b15`.

| Subtarefa | Estado                  | Implementação e evidência                                                                                                                                                                                                                                                                            |
| --------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N2.1      | Aceite local comprovado | `ebc299d` e `6f33edb`. O smoke conferiu OCR em PDF de imagem e texto/células/slides de DOC/XLS/PPT gerados a partir de fixtures sintéticas. Conversor e OCR ficam em processo separado. Arquivos malformados foram recusados. `599fa14` acrescentou OCR por página e fixture mista.                  |
| N2.4      | Aceite local comprovado | `11ff0f2`, `5ab9528`, `6f33edb`. BGE-M3 no Ollama em CPU, 1.024 dimensões, vetores gravados em pgvector. Concorrência da configuração, troca atômica e preservação do perfil anterior após incompatibilidade foram exercitadas. Os provedores autenticados aprovados permanecem na matriz normativa. |
| N3.3      | Em validação            | `1e3c627` e `e25e072`. Rotação e revogação de credenciais cifradas vinculadas a um agente C1. Drive e Graph têm adaptadores de ACL com interseção no servidor. A cobertura equivalente de ACL dos demais provedores e os ensaios G4 continuam abertos.                                               |
| N3.4      | Em validação            | `8bee6d7`, `5ab9528`, `adbb854`, `599fa14`. Checkpoints nativos do Drive e do Graph, exclusão prioritária, confirmação de sinais e webhooks de GitHub/GitLab/Bitbucket. Permanecem abertos os webhooks nativos fora do Git e os fluxos nativos específicos dos outros provedores.                    |

**G1/G3 comprovados na rodada `6f33edb`.** Os três checks passaram. O smoke aprovou seis cenários Playwright em **5,7 s** e rodou as regressões PKG-01 a PKG-04. Recuperação da ingestão em **6.541 ms**, **19 segmentos** e **quatro pedidos concorrentes**. Backup em **9 s**, restauração em **13 s**. O BGE-M3 (digest `7907646426070047a77226ac3e684fbbe8410524f7b4a74d02837e43f2146bab`) produziu similaridade **0,8681** para a paráfrase pt/en e **0,2950** para o texto distinto em **1.920 ms**. Valores medidos em fixtures descartáveis. [Checks](https://github.com/giovanimarin/knowledge-manager/actions/runs/46053774259) · [Smoke, G3 e modelo](https://github.com/giovanimarin/knowledge-manager/actions/runs/46053774259/artifacts/15226450347) · [Auditoria/SBOM](https://github.com/giovanimarin/knowledge-manager/actions/runs/46053774259/artifacts/15224439965)

A rodada `8bee6d7` detectou descarte dos cabeçalhos de assinatura pelo proxy. A correção encaminha a prova apenas nas rotas de webhook. O verify local do código `599fa14` executou **30 testes em 6,08 s**, sem falhas ou omissões, incluindo recuperação de cursor após falha de leitura.

**G4 autenticado pendente.** Fixtures de protocolo e credenciais sintéticas cobrem as operações locais identificadas no runbook. Nenhuma conta autenticada de provedor foi usada nesta rodada. [Contratos](packages/PKG-05-contracts.md) · [Runbook e matriz por provedor](packages/PKG-05-runbook.md)

### Revisão por provedor do head `8d07ff6`

A nova rodada preserva o aceite local de N2.1/N2.4. N3.3 e N3.4 seguem em validação. A última linha de base aceita permanece **85% ponderado (14/16)** até a conclusão da nova rodada e dos critérios abertos.

| Provedor   | Prova local positiva e negativa adicionada                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| GitHub     | Checkpoint da árvore, permissão efetiva da conta e recusa após perda de leitura. Teste HTTP em `tests/ingestion-git.test.mjs`.                   |
| GitLab     | Commit pinado, páginas da árvore e associação ativa com papel suficiente. Guest e associação ausente não autorizam importação.                   |
| Bitbucket  | Commit e permissões vinculados ao repositório e à conta. Inventário incompleto e continuação fora da origem são recusados.                       |
| Drive      | Changes API, token do canal e replay por número da mensagem. Quarentena de derivados com cursor e geração da credencial.                         |
| SharePoint | Graph delta, ID repetido seguido de tombstone e verificação de ACL mesmo sem URL de download. Validação da inscrição e do clientState no smoke.  |
| OneDrive   | Graph delta e negação de ACL ou continuação fora da origem. Validação da inscrição e do clientState no smoke.                                    |
| Confluence | Polling CQL e prova de leitura para cada conta mapeada. Negativa ou resposta ambígua bloqueiam a importação.                                     |
| Notion     | Polling paginado, confirmação direta da ausência e HMAC. Acesso à integração não autoriza pessoas locais.                                        |
| S3         | HEAD público para a versão listada, GET condicional, retry e evento SNS assinado. Versão divergente e acesso privado impedem a disponibilização. |
| GCS        | HEAD público para a geração listada, retry e Pub/Sub autenticado. Geração divergente, audiência inválida e acesso privado seguem em quarentena.  |

`4b98be4`, `803910c`, `14a408b`, `f4a5f62`, `f6fd7f3` e `8ed2a77` registram a implementação. O primeiro smoke encontrou uma sessão C ausente na fase compartilhada. A fixture passou a validar os IDs de fontes de A na fase dedicada, usando a sessão real de C. Os testes de rotação e revogação usam credenciais sintéticas para cada provedor. [Falha intermediária](https://github.com/giovanimarin/knowledge-manager/actions/runs/46161600837) · [Contrato](packages/PKG-05-contracts.md) · [Matriz operacional](packages/PKG-05-runbook.md#cobertura-por-provedor)

G4 autenticação real **pendente para todos os provedores**. Continua aberta a entrega autorizada de conteúdo quando as fontes Notion, S3 ou GCS não oferecem uma prova suficiente de ACL privada na operação configurada. O polling CQL é o caminho atual para Confluence com credenciais REST.

Na rodada `f6fd7f3`, os **três checks obrigatórios passaram**, com regressões PKG-01 a PKG-04, seis cenários Playwright em **7,3 s** e isolamento bidirecional A/B/C. O smoke verificou credenciais sintéticas de todos os provedores, Graph básico, canais Drive, HMAC Notion, SNS assinado, Pub/Sub com OIDC e a quarentena em resposta à negativa de origem. A ingestão recuperou em **6.995 ms** com **20 segmentos** e **quatro pedidos concorrentes**. Backup em **10 s** e restauração em **14 s**. [Três checks](https://github.com/giovanimarin/knowledge-manager/actions/runs/46161889506) · [Smoke e G3](https://github.com/giovanimarin/knowledge-manager/actions/runs/46161889506/artifacts/15270187794) · [Auditoria e SBOM](https://github.com/giovanimarin/knowledge-manager/actions/runs/46161889506/artifacts/15270505905)

Os commits `8ed2a77`, `f8332a3` e `40c40d1` reforçam reconciliação Graph/Notion, mapeamento gerenciado e repetição do mesmo recibo após perda de resposta. O `pnpm verify` local de `40c40d1` passou com **38 testes**, em **6,88 s** na etapa de testes, sem falhas ou omissões.

### Autorização privada após a revisão de `15d8c0b`

**N3.3 e N3.4 permanecem abertas. A linha de base aceita é 85% (14/16).** A [proposta de decisão arquitetural](decisions/pkg-05-private-authorization-proposal.md) documenta a prova por identidade na origem e a alternativa de cópia administrada explícita. A custódia de credenciais por pessoa ou papel, a política de confiança e a transferência para gestão local aguardam decisão. G4 autenticado segue pendente para todos os provedores.

| Provedor | Cobertura reforçada no smoke                                                                                                                             | Critério ainda aberto                                                                         |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Notion   | Agente com credencial e pessoa mapeada não consegue promover a página privada, inclusive com marcador público incompatível.                              | Vincular e revalidar uma credencial da própria pessoa, quando disponível no plano autorizado. |
| S3       | Evidência pública vinculada ao ETag, leitura pelo membro mapeado, negativa ao outro usuário com papel local, retirada de derivados e replay concorrente. | Provar leitura privada da versão com principal ou papel federado, sob delegação aprovada.     |
| GCS      | Evidência pública vinculada à geração, interseção com ACL local, negação por versão ambígua, retirada de derivados e replay concorrente.                 | Provar leitura privada da geração com OAuth da identidade vinculada.                          |

O CI anterior aprovou A/B/C no head `15d8c0b`. Esta rodada acrescenta `2dd2056` e `3edd842`. O aceite dos novos cenários depende da execução no head revisado. [Linha de base do CI](https://github.com/giovanimarin/knowledge-manager/actions/runs/46162393378)

O smoke de `cf77a1d` encontrou um deadlock PostgreSQL durante o replay concorrente da revogação, entre o lock compartilhado da autenticação do agente e a atualização de `policy_epoch`. `24557b2` ordena o lock de mutação antes dos locks de autenticação do serviço. O cenário concorrente permanece ativo. [Execução que detectou o deadlock](https://github.com/giovanimarin/knowledge-manager/actions/runs/46165226036)

### Implementação local da direção nativa após `97293fe`

N3.3 e N3.4 seguem abertas. A linha de base aceita é **85% (14/16)**. Os commits `ca52a03` e `59a8261` implementam provas delegadas vinculadas ao escopo e revalidação antes de ler conteúdo e derivados. OAuth/STS/PAT reais e o broker de delegação autorizado permanecem pendentes de G4. Nenhuma custódia de credencial pessoal foi habilitada. [Runbook](packages/PKG-05-runbook.md#verificador-privado) · [ADR proposta de cópia administrada](decisions/pkg-05-managed-copy-proposal.md)

Fixtures locais exercitam Notion pessoa/bot, GCS identidade e geração, S3 identidade STS, versão e KMS negado. O smoke usa outro processo para os retornos de prova e inclui expirado, replay, erro, versão de política divergente, agente sem leitura e perda de autorização após publicação. O novo resultado depende dos checks do head revisado.

### Endurecimento antes de G4

A revisão de `b6f0e8e` confirmou a linha de base de **85% (14/16)**. O gate G4 continua pendente para Notion, S3 e GCS. O smoke agora exercita divergência entre o vínculo de ACL e o marcador persistente do objeto privado. A política exige ambas as marcas para aceitar a prova. O socket da fixture usa modo 0660 com grupo explícito.

A homologação depende do broker e das identidades delegadas em sandboxes autorizados. A cópia administrada segue como ADR proposta e desabilitada. [Checks da linha de base](https://github.com/giovanimarin/knowledge-manager/actions/runs/46175615397)

### Continuação do PR #14 — cobertura prioritária e homologação

**85% ponderado (14/16 aceitas).** N1 30/30, N2 30/30, N3 15/30, N4 10/10. N3.3/N3.4 seguem abertas. A leitura anônima real confirmada de um site e uma API REST não encerra um ciclo G4. A API REST ganhou um runner para documento e catálogo e regressões de snapshot, atualização, exclusão, cursor e isolamento. O bloqueio de origem externa foi trazido ao PKG-05 com a mesma guarda de fixture usada no PKG-06. O head revisado anterior `cb54049` tem 41 testes e 3/3 checks como evidência de base. [Matriz por fonte, evidência pública e intervenções agrupadas](packages/PKG-05-homologation.md).

### Laboratório público de G4

Workflow dedicado para sites, REST e GitHub público, com referências sintéticas imutáveis e execução manual. O protocolo separa conectividade, leitura real, reconciliação C3, isolamento A/B/C, retirada administrada e revogação nativa. O resultado por operação fica no artefato do workflow e no PR #14. PKG-05 permanece em 85% (14/16) até os critérios integrais de N3.3/N3.4 e revisão G4. [Procedimento](packages/PKG-05-homologation.md#laboratório-público-controlado-no-actions).

No [run público](https://github.com/giovanimarin/knowledge-manager/actions/runs/46311928436), Sites (3 páginas por revisão) e REST (2 registros em 2 páginas por revisão) passaram por leitura real, ingestão/publicação, reconciliação, conflito de cursor, retirada C1 e isolamento A/B/C. A API GitHub anônima retornou 403 naquele run. A nova seleção GitHub isolada usa token efêmero de leitura na API e compara os bytes com download raw anônimo. O artefato correspondente e a conclusão desse ensaio ficam no PR. Revogação nativa e provedores autenticados seguem sujeitos a G4.

O [ensaio GitHub público isolado](https://github.com/giovanimarin/knowledge-manager/actions/runs/46312323919/artifacts/15329549438) passou com checkpoint nativo nas duas revisões e SHA-256 coincidente em API/raw anônimo. Sites, REST e GitHub público têm evidência real de reconciliação, publicação/indexação e isolamento. A retirada de acesso comprovada foi administrada pelo KM. N3.3/N3.4 e G4 global permanecem pendentes de permissões nativas, sandboxes autenticados e revisão formal. O percentual não muda.

### Revisão de granularidade

**91,19% de progresso granular; 85% (14/16) de aceite histórico integral.** N1, N2 e N4 mantêm 30/30, 30/30 e 10/10. N3 mantém 30 pontos, com 15 já aceitos em N3.1/N3.2, mais 3,28125 parciais em N3.3 e 2,90625 em N3.4. Nenhum provedor foi admitido em produção. Homologação pública é evidência de operação real; homologação autenticada e aceite G4 seguem abertos por provedor. [Matriz por operação e reconciliação](packages/PKG-05-homologation.md#pontuação-granular-por-operação) · [Padrão para próximos pacotes](packages/connector-progress.md).

A auditoria corrigiu raiz ausente do crawler (sem inventário vazio autoritativo) e expiração ambígua em ACL GitLab. O laboratório privado ficou automatizado até as fronteiras de autorização externas; falta configurar ambiente protegido, sandbox e identidades. GCS/S3 têm pré-ensaio executável de prova nativa com credenciais efêmeras. [Auditoria e intervenções consolidadas](packages/PKG-05-authenticated-gates.md).

A auditoria também fechou a perda mascarada por 404 no ref Git configurado. O runner gerenciado retira o conteúdo pelo fluxo C3 com cursor e geração atestados. Um blob isolado com 404 continua falha de leitura, distinto da perda da fonte.

### Implementação primeiro — estado do PKG-05

| Indicador                        | Estado                                                                                                                                   |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Implementação                    | **100% do checklist de código (16/16)**. O broker e o runner internos completam as dependências identificadas na auditoria.              |
| Validação automatizada essencial | Evidência no verify e nos checks obrigatórios do head, com testes de escopo, replay, revogação, credenciais temporárias e reconciliação. |
| Homologação funcional            | Três fluxos públicos exercitados (Sites, REST e GitHub). Ensaios autenticados restantes em H2.                                           |
| Segurança real                   | Negativas e isolamento comprovados no KM descartável; revogação e rotação nativas e revisão G4 por provedor pendentes.                   |
| Prontidão produtiva externa      | **0/12 conectores externos liberados**. G4 e rollout seguem bloqueantes.                                                                 |

A linha histórica de **85% de aceite integral e 91,19% granular** permanece acima. Esses valores usam critérios mistos antigos e não são substituídos pelo indicador de código. [Auditoria de implementação](packages/PKG-05-implementation.md) · [Método global](specification/delivery.md) · [Fila final e MVP](FINAL-HOMOLOGATION.md).

**Continuidade PKG-06.** O PR #15 continua empilhado em `feat/pkg-05`. Validar a nova base com C1/C3, broker e runner sob configuração descartável e manter fontes não homologadas inelegíveis. Implementar recuperação e respostas com os contratos internos sem aguardar sandboxes G4; manter as campanhas de modelo/RAG e a evidência nativa no backlog H3. Nenhum merge nem ativação é implícito.

## PKG-06 — gate parcial e implementação

No gate histórico sobre `cb54049`, Produto autorizou o desenvolvimento. Naquele ponto, PKG-05 registrava **85% ponderado (14/16)**, N3.3/N3.4 abertas e G4 pendente por provedor. [Decisão, dependências e critérios](decisions/pkg-05-pkg-06-partial-gate.md) · [Plano PKG-06](packages/PKG-06.md).

| Marco        | Delta e evidência                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gate parcial | Lista produtiva vazia por provedor, bloqueio em conexão, credencial, sync, webhook, C1 e ingestão. A integração de conectores sintéticos usa sobreposição descartável.                                                                                                                                                                                                                                                     |
| N1           | Busca híbrida, rerank, contexto adjacente, citações versionadas e checagem de epoch. A/B em Compose padrão: 11 gates de conector (inclui crawler legado), dois casos positivos pt/en, três negativos, 100% recall@10, citações válidas e abstenção nessa amostra. Citação negada após revogação. C dedicado recusou tokens de A e vice-versa em busca e geração.                                                           |
| N2/N3        | Geração extrativa local e porta Ollama via socket, perfis e instruções versionados, avaliação sintética, aprovação para promoção. C5 em Compose com stub Unix validou conexão, contabilização retornada, bloqueio antes de aprovação, ativação e restauração de instruções. `pnpm verify`: 50 aprovados, sem omissões. Os números do benchmark são de uma amostra pequena e não comprovam RNF-06 em corpus representativo. |

Pendentes de aceite integral: ensaio do modelo local real e G4 de modelos, políticas/adaptadores remotos, hierarquia completa de instruções, metering integrado de produção, matriz de avaliação ampliada e regressão integral A/B/C. O clean smoke local completo parou na dependência `clamd` ausente. PKG-06 segue em desenvolvimento e requer revisão do PR empilhado. O escopo normativo permanece na matriz V1 e nos critérios do plano.

Cache local de seleção de evidências ligado a tenant, principal, epoch, revisões e contexto ordenado, com TTL de 60 s e reautorização em cada uso. Hit contabiliza zero tokens de geração. O CI da primeira revisão aprovou verify e auditoria, e encontrou a rejeição da migração 14 no restore. A versão e o checksum da migração foram incluídos no validador. O Ollama local subiu sem modelo: o proxy devolveu HTTP 403 nos registros consultados para obter os pesos.

### Delta da revisão de `50b6281`

- A única sondagem adicional ao registry confirmou HTTP 403 do Envoy no CONNECT, antes de alcançar o registry Ollama. Nenhum peso foi baixado. Modelo real depende de artefato local ou mirror autorizado com licença e digest verificáveis.
- Migração 15 adiciona revisões por tenant/espaço/canal web e agregados diários de uso. Preferências são tipadas e resolvidas por campo com precedência plataforma → tenant → espaço → canal → consulta. Mudança ativa avança epoch. O endpoint protegido de uso retorna contagem, latência acumulada, tokens retornados pelo provedor e hits. Nenhum conteúdo de consulta entra na medição.
- Dataset v2 separa a avaliação sintética de modelo, com oito casos pt-BR/en, do smoke de recuperação e citações em Compose. Cobertura de precedência, entradas adversariais, abstenção, fonte externa já indexada e negação A/B. Pesos reais, qualidade representativa e G4 seguem pendentes.
- Fixtures do conector exigem flag, classe de execução descartável e marcador somente leitura montado pela sobreposição descartável. O Compose padrão preserva acesso à wiki nativa e o bloqueio G4.

### Delta da revisão de `60bd504`

- Corpus operacional versionado com seis domínios em pt-BR/en, recuperação e precisão de citações desagregadas, denominadores e percentis do smoke.
- Matriz por campo da hierarquia, integração com revogação enquanto o stub responde e isolamento de instruções e agregados A/B com ambos os tenants autorizados a governar seus próprios dados.
- Migração 16 separa contadores históricos, sem modelo, cache, stub e provedor sem atestado. O perfil avaliado em stub fica restrito à classe de fixture. [Plano de pesos, G4 e desempenho](packages/PKG-06-model-gate.md).

### PKG-06 — linha de base anterior à reconciliação

Contagem operacional desta revisão, com peso igual por subtarefa e sem substituir os gates normativos. **8 de 12 subtarefas entregues localmente (66,7%)**. Naquela revisão, PKG-05 registrava **85% (14/16)** com N3.3/N3.4 e G4 pendentes.

| Marco    | Entregue                                                                                       | Falta para aceite                                                             |
| -------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| N1 · 3/4 | Recuperação híbrida e rerank; ACL/cache/epoch; citações e retirada                             | Campanha RNF-02 na topologia e carga normativas                               |
| N2 · 3/5 | Instruções e revisão; perfil local e aprovação isolada por origem; metering e revogação em voo | Geração com pesos atestados; política e homologação G4 dos modelos aplicáveis |
| N3 · 2/3 | Regressões sintéticas pt-BR/en; coleta, holdout e relatório reproduzíveis                      | Campanha RNF-06 independente com corpus/ACLs revisados e modelo real          |

A última linha de base executada no produto foi `0492d11`: 52 testes, 3/3 checks, 16/16 recuperações, 21/21 citações resolvíveis, 16/21 relevantes e 4/4 abstenções. A nova ferramenta reaproveita o harness e o holdout propostos no PR #20 e acrescenta coleta C1 de busca/resposta/citações e verificação offline de licença e pesos. [Reprodução](packages/PKG-06-evidence.md) · [CI do PR](https://github.com/giovanimarin/knowledge-manager/pull/15/checks).

**Intervenções de aceite** — disponibilizar arquivo ou mirror autorizado com manifesto independente, licença e SHA-256; disponibilizar ou validar o inventário da topologia RNF-02 e o corpus/ACLs independentes para RNF-06; reservar revisão independente de evidências e autorizações formais de G4. [Fila do gate](https://github.com/giovanimarin/knowledge-manager/issues/16).

### PKG-06 — reconciliação sobre `007a53d`

A contagem anterior de 8/12 reúne entregas locais e campanhas de aceite. A tabela separa esses resultados para seguir a metodologia global.

| Indicador                        | Estado                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Implementação                    | Parcial. Busca lexical, semântica e híbrida com ACL, rerank, geração extrativa, adaptador Ollama local, citações, abstenção, cache e agregados por tenant implementados. Faltam adaptador remoto e política de despacho por provedor e classe, revisão completa das operações C5 e cobertura de integração da revogação de credencial de serviço durante a inferência. |
| Validação automatizada essencial | `pnpm verify` no código reconciliado. Os três checks Foundation e os artefatos de regressão ficam vinculados ao head do PR.                                                                                                                                                                                                                                            |
| Homologação funcional            | Baseline lexical e inferência simulada disponíveis. Ensaio com pesos atestados, RNF-02 e RNF-06 permanecem em H3.                                                                                                                                                                                                                                                      |
| Homologação de segurança real    | Pendente para provedores de modelos. A regressão descartável verifica interrupção da chamada ao socket e supressão de citações após revogação de ACL ou sessão.                                                                                                                                                                                                        |
| Prontidão produtiva              | G4 pendente. Aprovar avaliação C5 não libera perfil de geração fora do laboratório. Wiki nativa elegível continua disponível no fluxo extrativo. Conectores externos permanecem bloqueados.                                                                                                                                                                            |

PKG-07 é o próximo pacote do roadmap. O trabalho de chat pode usar a base de recuperação e citações do C4. O encerramento de desenvolvimento do PKG-06 ainda depende das lacunas de engenharia acima. Pesos e campanhas externas seguem na [fila H3](FINAL-HOMOLOGATION.md).

### PKG-06 — fechamento das lacunas sobre `3194621`

| Indicador             | Estado                                                                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Implementação         | 6/6 blocos cobertos na auditoria de implementação abaixo.                                                                                              |
| Automação essencial   | Build, lint, types e testes essenciais via `pnpm verify`; regressões, migrações 17–18 e artefatos vinculados aos três checks Foundation do head do PR. |
| Homologação funcional | Adaptadores testados nas fronteiras HTTP/Unix com dados sintéticos. Pesos reais, provas por provedor e campanhas RNF-02/RNF-06 continuam em H3.        |
| Segurança real        | Evidência automatizada de revogação de ACL, sessão e credencial de serviço no laboratório. Permissões, escopos e rotação nativos de provedores em H3.  |
| Prontidão produtiva   | Modelos e conectores externos continuam sob G4. Wiki nativa autorizada permanece disponível.                                                           |

| Bloco auditado                                          | Estado                                                                                                                                                                                   |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1 · Recuperação, rerank, relações, contexto e citações | Implementado. ACL e época antes de leituras derivadas, rerank e emissão; relações respeitam escopo de página/espaço e orçamento.                                                         |
| N2 · Portas de geração e política de despacho           | Implementado. Ollama e seis protocolos remotos, destinos controlados, saídas validadas, limites e cancelamento; bloqueio produtivo preservado.                                           |
| N2 · Governança C5 de perfis, credenciais e instruções  | Implementado. Revisões e opções de modelo por escopo, segredo cifrado/redigido, teste antes de ativação, restauração e aposentadoria auditáveis. Complemento geral local e identificado. |
| N2 · Cache, métricas e revogação                        | Implementado. Regressões no cache e nos limites A/B; corte de inferência por ACL, sessão e token de serviço.                                                                             |
| N2 · Controles completos de orçamento e priorização     | Implementado. Limites por chamada e orçamento remoto durável por tenant/dia. Lotes sintéticos usam vaga própria, preservando a capacidade interativa.                                    |
| N3 · Avaliação versionada e aprovação                   | Implementado. Avaliação pt/en, approval vinculada a revisão e modo de evidência, coleta e relatórios offline. Campanhas de aceite em H3.                                                 |

O PKG-07 consome C4 para busca, citações e inferência reautorizadas. Histórico, turnos, SSE, replay, compartilhamento e anexos conversacionais seguem no contrato do PKG-07. [Contrato e operações](packages/PKG-06.md) · [Fila H3](FINAL-HOMOLOGATION.md).

## PKG-07 — Chat Web

[Contrato com marcos e critérios](packages/PKG-07.md). Dependência direta em `feat/pkg-06` e nos serviços C4/C5 de busca, inferência e resolução de citações. O PR fica empilhado e em rascunho.

| Indicador             | Estado                                                                                                                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Implementação         | Dez capacidades auditadas no contrato do PKG-07. N1 e N2 com conversas, turnos, cancelamento, SSE, replay e vínculos de ramo. N3 entrega UI, compartilhamento, exportação Markdown/PDF assíncrona, feedback, proposta de rascunho e anexos TXT/Markdown/CSV/PDF/DOCX com scan. |
| Automação essencial   | Build, lint, tipos, testes de protocolo e regressões de C4 no clean smoke. Evidências publicadas nos checks do PR.                                                                                                                                                             |
| Homologação funcional | Exercícios automatizados em laboratório. Jornadas manuais integradas seguem em H4.                                                                                                                                                                                             |
| Segurança real        | Homologação final pendente. Os testes essenciais cobrem isolamento, retirada de ACL, replay e distribuição.                                                                                                                                                                    |
| Prontidão produtiva   | Revisão de rollout pendente. Proteções G4 de modelos e conectores preservadas.                                                                                                                                                                                                 |

| Marco | Tarefas e subtarefas                                                                                                                                                                                                                                                                                                            |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1    | Criação, busca, paginação, favoritos, arquivo, renomeação e exclusão. Persistência, idempotência, vínculo de ramo, cancelamento com atualização condicional.                                                                                                                                                                    |
| N2    | C4/C5 reutilizado com seleção elegível por escopo e complemento geral separado; sequência determinística, reconexão, revalidação de sessão e fonte antes de eventos e resolução.                                                                                                                                                |
| N3    | Composição responsiva, retry por novo ramo, citações abertas sob ACL, exportação assíncrona cifrada, com recibo e reautorização no resgate, compartilhamento interno dirigido e feedback. Arquivos TXT, Markdown, CSV, PDF textual e DOCX com scan e vínculo privado. Confirmação de rascunho sob fonte única, com ACL herdada. |
| N4    | Migrações 19–20, regressão Foundation e provas a registrar.                                                                                                                                                                                                                                                                     |

A retomada de turnos ou exportações após perda do processo exige uma nova sessão do titular que reabra o turno ou consulte o recibo. Propostas com múltiplas fontes ficam em revisão e não são gravadas em um destino com autorização mais ampla. OCR/visão e voz seguem em H4 e no pacote de canais, conforme o escopo V1. A homologação H4 cobre navegadores/dispositivos, revogação real e cenário MVP integrado.

## PKG-08 — Identidade federada e SSO

[Contrato e marcos](packages/PKG-08.md). A branch parte de PKG-07 e reutiliza as famílias de sessão, MFA e política C1.

| Indicador             | Estado                                                                                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Implementação         | 10 capacidades funcionais auditadas. N1/N2/N3 executáveis via OIDC/SAML com configuração por empresa, vínculo próprio ou assistido, consolidação protegida, JIT, grupos efetivos, painel, imposição e logout. |
| Automação essencial   | Protocolos assinados/negativas, regressão de identidade e migrações 21–22 no `verify` e nos três checks Foundation do PR.                                                                                     |
| Homologação funcional | Integração de protocolo com dados sintéticos, sem contas ou serviços externos.                                                                                                                                |
| Segurança real        | Ensaio por provedor, rotação, logout e medição de propagação na fila H1.                                                                                                                                      |
| Prontidão produtiva   | Depende de revisão G4, HTTPS, política de saída e configuração homologada por ambiente.                                                                                                                       |

N1 · Code PKCE e asserção SAML com audiência, destino, janela, correlação e consumo único. N2 · Identidade estável, JIT opcional, mapa de grupos e revogação de concessões derivadas. N3 · Sessões existentes, MFA local, administração em step-up, conta de emergência protegida e logout federado com revogação local. N4 · Regressões essenciais e homologação final em H1.

## PKG-UX — Acesso e Design System

[Issue #25](https://github.com/giovanimarin/knowledge-manager/issues/25) · [Contrato, aceite e atualização local](packages/PKG-UX.md).

| Indicador             | Estado                                                                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Implementação N1      | 100% das capacidades de código. Login e contexto local, convite/SSO, onboarding MFA, QR e chave manual, diagnóstico separado e identidade visual implementados. Aceite condicionado aos checks do head. |
| Implementação N2      | 10% estimados. Base de tokens e marca iniciada. Navegação, Wiki, editor, chat, administração e revisão integral continuam abertas.                                                                      |
| Automação essencial   | Verify, clean smoke, migrações, testes de login/MFA e auditoria/SBOM no PR.                                                                                                                             |
| Homologação funcional | Teste manual do ambiente já instalado após a revisão do N1; jornadas integradas no backlog final.                                                                                                       |
| Segurança real        | Provedores reais e campanhas abrangentes seguem na fila final.                                                                                                                                          |
| Prontidão produtiva   | N2 e homologação integrados continuam necessários para a V1. O PKG-09 pode iniciar em paralelo.                                                                                                         |

## PKG-09 — Motor multicanal e notificações

[Contrato e critérios por marco](packages/PKG-09.md). Base `feat/pkg-ux` em `5f9f89d`. O proprietário validou o acesso do PKG-UX N1. A duplicidade de **Gerenciar SSO** ficou no backlog do N2.

| Indicador             | Estado                                                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Implementação         | 4/12 subtarefas concluídas neste recorte (33%). A inbox verificada por provedor e o vínculo ainda dependem da integração do motor. |
| Automação essencial   | Verificação da base e da migração pelo CI Foundation.                                                                              |
| Homologação funcional | Pendente.                                                                                                                          |
| Segurança real        | Pendente.                                                                                                                          |
| Prontidão produtiva   | Pendente. Ativação de instalações externas bloqueada.                                                                              |

- N1 · Implementados cadastro, visão administrativa, pausa e rotação auditada de instalação, porta de adaptador e persistência deduplicada de eventos antes de ACK. Pendentes outbox, processamento durável, DLQ, estados e métricas de entrega.
- N2 · Implementadas emissão, prova, expiração e revogação de vínculo. Pendentes entrada C4, continuidade entre canais, confirmações, distribuição e reautorização de destinatários.
- N3 · Implementadas preferências por categoria, registro e leitura de notificações individuais e evento de acesso. Central web disponível. Pendentes cadência/resumos, fontes restantes, aprovação no canal e multimodal.

Contagem de implementação por subtarefa, com crédito somente para a subtarefa completa:

- N1 · 1/4 (25%). Cadastro e credenciais [x], recebimento integrado [ ], processamento/outbox [ ], operação e recuperação [ ].
- N2 · 0/4 (0%). Vínculo utilizável pelo canal [ ], continuidade C4 [ ], confirmação [ ], distribuição com reautorização [ ].
- N3 · 3/4 (75%). Preferências persistidas [x], central web [x], emissão deduplicada de aviso de acesso [x], fontes restantes, despacho agendado e multimodal [ ].

### Retomada após `c9bd8c5`

- N1 · A migração v24 mantém estado e tentativas da inbox e acrescenta outbox transacional com chave de entrega estável, seleção concorrente, backoff, DLQ e distinção de resultado incerto. A API administrativa expõe contagens por estado e reenvio com step-up. O agendamento do consumidor e a ligação ao runtime C4/transporte ainda são necessários para considerar completas as subtarefas N1.
- N2 · O runtime de entrega verifica instalação, geração da credencial, vínculo, empresa, membro e MFA antes do processamento e novamente antes do envio. Autorização de conteúdo, classificação, grupos, confirmações e continuidade ainda dependem da implementação C4/C6.
- Próximo ponto de integração: `apps/api/src/channels/delivery.ts` aceita um runtime transacional para processamento e renderização autorizada. O transporte deve usar a chave de entrega estável e sinalizar resultado incerto quando o provedor não garantir repetição segura. Ainda não há runtime registrado em produção.

### Integração C4/C6

- Hook HTTP passa o corpo original ao adaptador registrado e só responde após commit. O consumidor busca trabalho vencido por empresa e chama o runtime C4 instalado pelo controlador; a ativação externa continua bloqueada.
- Threads privadas verificadas criam turnos C4 com origem persistida. A retomada de conversa exige step-up na sessão web e confirmação de uso único, com vínculo e proprietário ativos. O C4 limita recuperação e renderização externas a evidências públicas autorizadas e revalida o vínculo no envio.
- Pendente: multimodal, confirmações de ações além da continuidade, destinatários coletivos, notificações agendadas e validação integrada do runtime com os transportes. O pacote continua aberto e o PKG-10 permanece aguardando.

- Anexos privados de canal passam pelo scanner e pela retenção temporária do C4. Documentos são extraídos, imagens podem usar OCR local e WAV pode usar `whisper-cli` no serviço de extração com `KM_CHANNEL_WHISPER_MODEL` apontando para um modelo local. O contexto privado não é despachado externamente.
- Cadência diária/semanal e resumo web usam janelas UTC. Os eventos de revisão do editor são emitidos na transação e a central reautoriza o documento na leitura. Ainda faltam fontes de aviso restantes, despacho externo, visão e metering multimodal, destinatários coletivos e outras confirmações.

- Confirmação de aprovação ou rejeição usa prova web vinculada ao vínculo ativo, à revisão pendente e à decisão explícita. O consumo no canal reavalia a ACL atual e chama o fluxo de revisão do editor na mesma transação.

- Para instalação com `KM_CHANNEL_PUBLIC_ORIGIN` HTTPS configurado, a entrega sem texto distribuível pode oferecer link temporário à conversa. A resolução exige sessão do proprietário, vínculo ativo e turno dentro da janela; a leitura subsequente continua no C4.

- O despacho de avisos usa opt-in por categoria e vínculo, fila persistente e reautorização antes do envio. O aviso externo é genérico, sem título ou prévia de documento. Ensaios reais de consentimento, templates e janelas continuam associados aos transportes oficiais.
- O serviço local de mídia também aceita visão por `llama-mtmd-cli` com caminhos absolutos em `KM_CHANNEL_VISION_MODEL` e `KM_CHANNEL_VISION_PROJECTOR`. A contabilização por organização guarda tipo de processamento, bytes e duração, sem guardar os arquivos originais.
- Grupos só recebem resposta quando o adaptador confirma a lista completa de destinatários, cada integrante tem vínculo ativo e a recuperação e a entrega revalidam cada fonte para todos. Quando a prova falha, a orientação para usar mensagem privada é genérica.
- As tentativas de envio são reservadas antes do efeito externo; uma interrupção deixa estado incerto auditável em vez de reenvio automático. Recibos verificados atualizam o estado sem regressão. Instalações podem restringir a distribuição a link ou bloqueio.
- Engatados os eventos de menção, responsabilidade, publicação, acompanhamento, prazo, lacuna, falha de indexação e orçamento. A contribuição confirmada de anexo cria rascunho restrito pelo fluxo Wiki.

### Balanço da integração

No head `e827d36`, a regressão obrigatória aprovou as migrações e o smoke C6 com PostgreSQL, turno C4, deduplicação, retry com chave estável e revogação antes do envio. A confirmação coletiva depende de a API oficial do adaptador comprovar a lista de destinatários no envio.

| Indicador             | Estado                                                                                |
| --------------------- | ------------------------------------------------------------------------------------- |
| Implementação         | 10/12 subtarefas, N1 3/4, N2 4/4, N3 3/4.                                             |
| Automação essencial   | Três checks aprovados em `e827d36`. O teste de integração usa transporte descartável. |
| Homologação funcional | Pendente com provedores e modelos locais em ambiente real.                            |
| Segurança real        | G4 pendente. Validação oficial de destinatários e eventos depende do adaptador.       |
| Prontidão produtiva   | Pendente. Instalações externas desabilitadas.                                         |

Pendências de engenharia para concluir os dois itens restantes: conciliação operacional de estado incerto, circuit breaker e política de retenção da fila; unidades multimodais reais, envio direto de mídias autorizado e janelas de avisos por empresa. Este PR mantém o PKG-10 sem início.

### Fila vertical — decisão #29

A unidade de execução passa a ser uma feature pequena, com aceite funcional ponta a ponta e regressão direcionada. Preservar os cinco indicadores, os gates e o histórico. Não reiniciar PKG-09; conferir o delta do head e fechar apenas lacunas remanescentes. Fila inicial: F09-A1 conciliação incerta; A2 circuit breaker; A3 retenção; B1 unidades multimodais; B2 envio de mídia autorizado; B3 janelas por tenant. Cada item tem sessão independente e aceite observável; o denominador normativo 12 permanece. W01 reprodução/correção de criação de espaço pela UI com persistência após recarga; W02 criar/editar/publicar/pesquisar página; W03 consulta Chat com fonte autorizada. Falha Wiki relatada pelo proprietário, causa ainda não reproduzida. Executar em ambiente descartável, sem intervenção manual do proprietário. Decomposição dos pacotes restantes e critérios na [issue #29](https://github.com/giovanimarin/knowledge-manager/issues/29). Sem alteração de escopo ou liberação produtiva.

### F09-A1 — Conciliação de entrega incerta

Um recibo autenticado de entrega ou leitura encerra a tentativa incerta e cancela um retry já agendado para a mesma chave. O recibo genérico de falha não comprova que a tentativa incerta pode ser reenviada. Instalação, geração e isolamento do tenant continuam obrigatórios. A regressão em `scripts/channel-integration.mjs` cobre falha ambígua, recibo repetido, ordem de entrega/leitura e confirmação recebida antes do retry, usando PostgreSQL real e transporte descartável. Próxima feature na fila: F09-A2, circuit breaker.

Evidência F09-A1: [clean smoke aprovado](https://github.com/giovanimarin/knowledge-manager/actions/runs/46520750131/job/142208537904) no SHA `4dfe2ff6aced7dc0e9e4571764cae0e9308f0532`. O teste confirmou que falha ambígua não autoriza reenvio, leitura não regride após recibo antigo e recibo positivo cancela o retry antes de outro despacho. O check global de formatação permanece pendente. A próxima feature é **F09-A2 — Circuit breaker**.

### F09-A2 — Circuit breaker de canal

O histórico persistido de tentativas controla o circuito por empresa, instalação e geração. Cinco falhas consecutivas pausam envios por um minuto. Após a pausa, o fence da outbox permite uma sonda por instalação. Falha na sonda reinicia a pausa e sucesso fecha o circuito. A regressão PostgreSQL usa duas empresas com o mesmo identificador de instalação e verifica a recuperação após a pausa real, preservando as permissões do usuário de runtime. Próxima feature: F09-A3 — Retenção.

### F09-A3

Limpeza idempotente elimina payloads vencidos e mantém os identificadores de deduplicação. O consumidor também recusa eventos com mais de 24 horas ao reservar a inbox. Regressão PostgreSQL cobre expiração e isolamento. Próximo item: F09-B1.

### F09-B1

Contabilização registra páginas PDF, arquivos, imagens e milissegundos de áudio, com bytes observados. O retorno do extrator de imagem deve representar uma unidade por arquivo. Regressão C6 processa PDF e texto e verifica unidades e RLS. Próximo item: F09-B2.

### F09-B2

Envio de mídia exige publicação elegível, arquivo íntegro, vínculo ativo e época de política estável após adquirir o bloqueio da entrega. Regressão usa um PDF publicado, tenta acesso por outra empresa e retira a publicação após enfileirar. Próximo item: F09-B3.

### F09-B3

Alterações de janela reaplicam dia, horário e fuso a avisos futuros ainda não lidos ou enfileirados. Avisos críticos seguem imediatos. Regressão usa preferências e fusos de duas empresas, verificando reprogramação sem efeitos cruzados. Próximo passo: conferir as quatro evidências e os três checks Foundation no head de fechamento.

### Fechamento de implementação do PKG-09

| Indicador                  | Evidência                                                                                                                                                                                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Implementação              | **12/12 (100%)**. Os marcos N1, N2 e N3 estão completos para desenvolvimento.                                                                                                                                                                                    |
| Automação essencial        | Três checks Foundation aprovados no SHA de código `48014944157e16d57e3b44f7458322b88f7fe349`. O [clean smoke](https://github.com/giovanimarin/knowledge-manager/actions/runs/46551926309/job/142317194879) executou as regressões PostgreSQL de A3, B1, B2 e B3. |
| Homologação funcional      | Pendente com transportes oficiais e modelos reais no backlog final.                                                                                                                                                                                              |
| Segurança em ambiente real | Pendente. G4 segue separado da implementação.                                                                                                                                                                                                                    |
| Prontidão produtiva        | Pendente de aceite. As instalações externas seguem desabilitadas.                                                                                                                                                                                                |

PR #28 em rascunho. PKG-10 tecnicamente apto, ainda não iniciado.

## PKG-10 — WhatsApp Cloud API

Base PKG-09, C4/C6 e [contrato de integrações](specification/integrations.md). Sequência: configuração oficial e validação de conta/número → desafio e webhook autenticado → identidade e mensagens C6 → envio e estados → mídia e recuperação. Testes com conta Meta, consentimento, limites e G4 ficam em H4. A ativação externa permanece bloqueada até o gate aplicável.

- Configuração: credencial por instalação inclui versão Graph, conta, número, token de acesso, segredo de aplicativo e token de verificação. Consulta oficial de associação só navega pela origem fixa. Regressão cobre paginação, conta divergente e ausência de redirecionamento.

- Webhook e vínculo: desafio Meta, HMAC sobre bytes originais, associação conta/número e normalização de lotes, texto e prova `/vincular`, com ACK após commit do C6. Envio segue na próxima vertical.

- Conversação: texto segue para a outbox C6 e é enviado pela Graph API oficial. Janela de atendimento de 24 horas usa o horário autenticado da Meta e a geração vigente. Timeout ou 5xx deixa resultado incerto. Nenhum template tarifável foi habilitado.

- Mídia e estados: metadados vinculados ao número, download autenticado em origem restrita com tamanho e checksum, upload oficial e entrega pelo C6. Recibos Meta autenticados conciliam pela chave opaca e pelo destinatário; falha incerta não vira retry automático.

- G4: a integração oficial é registrada. Ativação exige instalação explicitamente aprovada no deployment (`KM_WHATSAPP_G4_INSTALLATIONS`, em pares `tenant/installation`), MFA de step-up e revalidação Graph. A lista padrão vazia bloqueia tráfego externo no processo real.

- Áudio: mídia OGG/Opus da Meta é validada e convertida localmente por ffmpeg antes da transcrição C4, com limites e duração medida. Os binários e modelos seguem separados no procedimento de homologação.

- Fora da janela, somente avisos com opt-in atual do C6 podem usar um template Meta aprovado, com nome e idioma validados no teste oficial. A autorização de template por instalação (`KM_WHATSAPP_APPROVED_TEMPLATES`) é separada do G4 e vazia por padrão.

- Recuperação: rejeição explícita de credencial (HTTP 401 ou código Meta 190) suspende a instalação, avança a geração, revoga vínculos e gera aviso administrativo sem expor a credencial. Resultado de envio incerto mantém a conciliação segura C6.

- Egress: Compose mantém a rede interna. Um relay Unix opcional (`scripts/whatsapp-relay.mjs`) restringe transporte às origens Meta. A homologação usa um diretório protegido, `KM_WHATSAPP_RELAY_DIR` e `KM_WHATSAPP_RELAY_SOCKET=/km-meta/meta.sock`, sem NAT ou proxy aberto.

- Feedback: comandos de canal `/util` e `/nao-util` atualizam o último turno C4 privado do vínculo autenticado, reutilizando a persistência e o aviso do chat web.

- Retenção: o C6 remove metadados da janela de contato expirados mesmo sem novas mensagens, mantendo apenas o identificador necessário à deduplicação.

### Fechamento do PKG-10

| Indicador             | Estado                                                                                                                                                                                                                                                                       |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Implementação         | **7/7 (100%)**. Configuração, webhook, vínculo, recebimento, conversação/envio, mídia e estados/recuperação integrados ao C4/C6.                                                                                                                                             |
| Automação essencial   | Três checks Foundation aprovados no SHA de código `5e49a17c1b32a35e078e01670f02944c3fe84b7b`. Seis regressões Meta de contrato e [smoke PostgreSQL com transporte descartável](https://github.com/giovanimarin/knowledge-manager/actions/runs/46558477651/job/142339492222). |
| Homologação funcional | Pendente com conta, número e credenciais Meta reais em H4.                                                                                                                                                                                                                   |
| Segurança real        | G4 pendente, inclusive egress, assinatura, revogação e confirmação oficial de recibos.                                                                                                                                                                                       |
| Prontidão produtiva   | Aguardando aceite. Listas de ativação e templates vazias por padrão.                                                                                                                                                                                                         |

PR #30 em rascunho sobre `feat/pkg-09`. PKG-11 tecnicamente apto, ainda não iniciado.

## PKG-11 — Microsoft Teams

Base PKG-10, motor C4/C6 e contrato Teams. Verticais: credenciais → autenticação Azure Bot e instalação → vínculo e mensagem → envio → anexos → distribuição → estados e recuperação. G4 e credenciais reais ficam em H4. Configuração aceita identidade Entra de tenant único e destino comercial do conector fixado por instalação.

- Autenticação e vínculo: JWT oficial exige emissor, público, chave endossada para Teams, serviço, número de instalação e tenant Entra fixados; atividades pessoais normalizam texto, prova e remoção. Grupos sem prova integral do público são recusados.

- Respostas e proatividade: o C6 carrega referência assinada e atual, o SDK monta a Activity, e o conector oficial envia com token da instalação. 429 é retry; timeout/5xx é incerto; credencial inválida suspende pelo C6. O relay Unix existente ganha modo Teams, preservando a rede interna.

- Anexos hospedados no conector: referências são aceitas somente na origem verificada. Download usa token do bot e limite de bytes, seguido por scanner e tratamento do C4. Envio usa upload oficial e referência do arquivo sobre rota autorizada.

- Estados: ResourceResponse identificada pelo conector é persistida na entrega. Recibos de leitura atualizam somente a rota e geração correlacionadas. Envio incerto conserva a proteção C6 contra duplicação.

- Teams Files pessoal pode fornecer link de download pré-autenticado para SharePoint. O adaptador fixa o host da empresa, restringe rota/formatos e não transmite token do bot ao host de arquivos.

- Distribuição coletiva: group chat usa lista viva do conector, autorização por destinatário no C6 e segunda conferência da lista imediatamente antes de enviar. Canais amplos sem prova da audiência não recebem conteúdo. A rota privada continua separada da coletiva.

### Fechamento do PKG-11

| Indicador             | Estado                                                                                                                                                                                                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Implementação         | **8/8 (100%)**. Instalação/credenciais, autenticação de eventos, vínculo, mensagens, conversação/envio, anexos, distribuição e estados/recuperação sobre C4/C6.                                                                                                                    |
| Automação essencial   | Três checks Foundation aprovados no SHA de código `361747e141c0774e6e25f2f91c677074d4a59744`. Cinco regressões focadas no protocolo e [smoke PostgreSQL](https://github.com/giovanimarin/knowledge-manager/actions/runs/46568879889/job/142374719689), com transporte descartável. |
| Homologação funcional | Pendente em tenant Teams real em H4.                                                                                                                                                                                                                                               |
| Segurança real        | G4 pendente, inclusive emissão real de JWT, políticas Microsoft e audiência.                                                                                                                                                                                                       |
| Prontidão produtiva   | Aguardando aceite. `KM_TEAMS_G4_INSTALLATIONS` é vazio por padrão.                                                                                                                                                                                                                 |

SDK oficial `@microsoft/agents-activity@1.10.2` fixado. PR #31 em rascunho sobre `feat/pkg-10`. PKG-11S ainda não iniciado.

### Decisão de prioridade — 2026-12-01

Por decisão do proprietário, PKG-11S (Slack) fica adiado, não cancelado, preservando seu escopo V1 e gates. Próximo pacote: PKG-12, sobre feat/pkg-11. PKG-11S permanece no backlog de implementação, a retomar antes do fechamento integral V1; não contabilizar como concluído. Preservar dependências normativas de PKG-14/15.

## PKG-12 — Administração e onboarding

A conversão de trial exige confirmação do operador e mantém a empresa, os colaboradores e as ACLs existentes. A ação é auditada.

Base PKG-11. PKG-11S permanece adiado por decisão do proprietário. C7 separa operações da plataforma e autorização da empresa. PKG-12B mantém o escopo financeiro completo.

- Console global iniciado com diretório operacional, MFA step-up e allowlist `KM_PLATFORM_OPERATORS` no formato `tenant/member`. Suspensão revoga sessões e vínculos. Branding tem persistência isolada por empresa.

- Telas conectadas: diretório e lifecycle global em `?plataforma`, e administração da empresa com colaboradores, convites, concessões, branding e auditoria. Mutações reutilizam autorização e step-up de identidade.

- Provisionamento compartilhado idempotente e convite temporário do primeiro administrador. Trial registra 14 dias, limite de 10 colaboradores e 1 GB (1.000.000.000 bytes), crédito comercial de 2.000 centavos e termos v1, sem cartão. A quota de colaboradores é verificada na mutação; o upload Wiki usa a quota persistida e recusa trial vencido.

- Interface de provisionamento compartilhado emite link de convite. Administração da empresa exibe plano, limites, crédito inicial e validade. O console chama lifecycle de colaboradores do C1 com confirmação.

- Demo pública somente leitura usa catálogo fictício separado do data plane. A interface consulta a API, sem edição, upload ou acesso a conteúdo de empresas.

- Operação global ajusta quotas de empresas padrão com validação de uso concorrente. Trial conserva os limites originais. Upload Wiki e inclusão de colaboradores aplicam os limites persistidos.

- O titular aceita a versão dos termos ao resgatar o convite inicial. A auditoria registra o aceite. Nome e cor da empresa são carregados na área de trabalho com isolamento pela sessão.

- O console da empresa permite alterar política de acesso e revogar concessões individuais pelo C1. A trilha do operador é separada da exposição de eventos de cada empresa. O guia opcional abre convites e permissões, SSO, Wiki e Chat. O console global controla a exibição do guia por empresa e audita a mudança.

| Indicador             | Estado                                                                                                                                                                                                                                                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Implementação         | Parcial em sete frentes. Há código para consoles, gestão básica, convite/provisionamento assistido, trial, demo, quotas e branding/auditoria. O escopo integral ainda está em aberto.                                                                                                                                                       |
| Automação essencial   | Regressão PostgreSQL incorporada ao clean smoke para C7, step-up, isolamento, provisionamento idempotente, titular, limite de colaboradores e demonstração. [Regressão isolada aprovada](https://github.com/giovanimarin/knowledge-manager/actions/runs/46655688328) para C7, conversão e flag de onboarding. Evidências do head no PR #32. |
| Homologação funcional | Pendente para jornada integral e controles operacionais.                                                                                                                                                                                                                                                                                    |
| Segurança real        | Pendente para verificação de e-mail, isolamento dos operadores e cenários reais de revogação.                                                                                                                                                                                                                                               |
| Prontidão produtiva   | Pendente de conclusão técnica e aceite.                                                                                                                                                                                                                                                                                                     |

PKG-12B mantém a monetização completa. PKG-14 mantém a execução da infraestrutura.

- Retomada do U1: o guia cadastra fontes em espaços autorizados, cria perfis Ollama em rascunho e cadastra instalações WhatsApp/Teams desativadas pelos serviços existentes. Validação e ativação permanecem nas operações próprias de cada integração.
- O trial já oferece exportação Wiki por espaço pelo C3, com download reautorizado e aviso de perdas. A portabilidade dos demais dados do trial permanece pendente.
- O titular recebe os papéis C1 de edição, administração de espaços e governança necessários para usar o guia, no mesmo commit da aceitação do convite.
- C7 registra solicitações idempotentes de migração/restauração, com consulta e cancelamento pré-execução, auditoria e step-up. O registro não ativa rotas. O executor e o smoke de cutover ainda pertencem à integração do PKG-14.
- A administração da empresa cria grupos, consulta e atualiza integrantes e aplica papéis a grupos pelo C1, com autorização e MFA nas mutações.

Nesta retomada, as seis lacunas receberam código. O ingresso, o percurso de configuração U1 e o registro administrativo de implantação/restauração cobrem o escopo de desenvolvimento desta rodada. Exportação ampla, cobertura comercial dos demais medidores e cobertura administrativa integral continuam em aberto.

| Lacuna                  | Estado                                                                                                                                                                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ingresso público        | Formulário, confirmação por e-mail, limites de emissão, aceite de termos e provisionamento atômico. A homologação depende do relay HTTPS configurado pelo ambiente.                                                                 |
| Guia inicial            | Cadastra recursos C3/C5/C6 pelos serviços autorizados. Inclui conexão e mapeamento de fontes, validação/avaliação de modelos e testes/ativação de canais pelos endpoints com seus gates.                                            |
| Exportação              | ZIP Wiki por espaço, com autorização comprovada no download. Demais dados e portabilidade de ACL pendentes.                                                                                                                         |
| Crédito                 | Reserva atômica e baixa pelo uso retornado no C4 remoto. Saldo e bloqueio no trial. Demais medidores ainda precisam do vínculo comercial.                                                                                           |
| Administração           | Grupos, integrantes e concessões adicionados. Criação de papéis usa o catálogo C1. Credenciais de serviço têm emissão, rotação e revogação. A cobertura administrativa ampliada, incluindo demais flags e versões, continua aberta. |
| Implantação/restauração | Registro C7, acompanhamento e cancelamento de solicitações pendentes prontos para integração. Execução, smoke e cutover dependem do PKG-14.                                                                                         |

[Regressão dirigida com PostgreSQL](https://github.com/giovanimarin/knowledge-manager/actions/runs/46663813988) comprova cadastros do guia, grupos, ZIP com isolamento e registro/cancelamento C7. PR #32 mantém os resultados do head. Homologação, segurança em ambiente real e prontidão produtiva permanecem pendentes.

Ingresso público habilitado pela configuração `KM_PUBLIC_TRIAL_ORIGIN` (origem HTTPS do KM), `KM_PUBLIC_TRIAL_EMAIL_URL` (relay HTTPS) e `KM_PUBLIC_TRIAL_EMAIL_KEY` (segredo do relay). O relay recebe POST JSON com `to`, `subject`, `text` e autenticação Bearer. A chave é provisionada pelo ambiente. O teste usa um transporte descartável na fronteira e não envia mensagens externas.

O C4 remoto usa `KM_TRIAL_MODEL_MICROCENTS_PER_UNIT` como tarifa comercial explícita do ambiente. Valor ausente impede despacho remoto pago em trial. A reserva usa a estimativa do metering; o retorno do provedor liquida as unidades observadas. Em falha com consumo incerto, a reserva permanece comprometida. Modelos locais seguem sem débito. O teste utiliza tarifa descartável.

### Decisão de prioridade — software funcional antes do produto comercial (2026-12-01)

Por decisão do proprietário, pausar ampliação de PKG-12 e manter PKG-12B, PKG-13, PKG-13S, PKG-14, PKG-15 e PKG-11S em stand-by, sem cancelamento ou redução do escopo V1. Preservar código e histórico. Priorizar candidato funcional integrado em branch própria a partir do head existente, sem merge dos PRs sem autorização: PKG-UX N2 com identidade visual aprovada e interface definitiva das capacidades centrais, W01–W03 e jornada ponta a ponta de identidade, Wiki, colaboração, fontes, RAG, chat, SSO, WhatsApp e Teams. Preservar administração necessária ao uso. Instalação local reproduzível, regressões essenciais e validação manual; credenciais externas e gates reais continuam explícitos, sem ativação indevida. Não declarar homologação ou prontidão produtiva sem evidências. Após aceite do candidato funcional pelo proprietário, retomar a camada comercial e operacional. Economia de tokens permanece obrigatória.

## FR-01 — Candidato funcional

| Etapa  | Escopo                                                |
| ------ | ----------------------------------------------------- |
| FR-01A | Consolidar o produto existente, instalação e W01–W03. |
| FR-01B | Aplicar a interface definitiva do PKG-UX N2.          |
| FR-01C | Validar as jornadas ponta a ponta.                    |
| FR-01D | Entregar um candidato funcional instalável.           |

### FR-01A

- W01: o perfil administrativo original governa identidade, enquanto a criação de espaço requer concessão de conteúdo. O bootstrap local aceita `--workspace` para atribuir os papéis existentes explicitamente. Para administradores locais existentes, `workspace-grant` aplica as concessões com auditoria e preserva a regra de delegação da API. A regressão no navegador cobre 404 sem acesso, sucesso e persistência após novo carregamento.
- W02: regressão de criação, edição, publicação e pesquisa pela Wiki. Revisão, publicação imutável e indexação são exercitadas pelo smoke existente de editor e ingestão.
- W03: o smoke C4/C5 verifica recuperação, citações autorizadas e revogação no chat persistido. A prova de geração do smoke é uma fixture isolada. O modelo real precisa de evidência separada.
- Instalação e integração: `make setup`, bootstrap documentado e smoke do Foundation. Os ensaios descartáveis cobrem C1, Wiki, colaboração, fontes, RAG, chat, OIDC/SAML e adaptadores WhatsApp/Teams. Credenciais reais e gates externos ficam para homologação.

### Inventário de telas para FR-01B

| Área                | Funcionalidades disponíveis                                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Acesso e onboarding | Login local, MFA, recuperação, convites, SSO, seleção de empresa, demonstração e guia inicial.                                      |
| Wiki e colaboração  | Espaços, busca, documentos, editor colaborativo, versões, revisão/publicação, anexos, comentários, importação/exportação e lixeira. |
| Conhecimento e chat | Fontes e conexões, perfis e avaliação, chat, citações, histórico, ramificação e exportação.                                         |
| Canais              | Instalação, validação, ativação condicionada, notificações e preferências.                                                          |
| Administração       | Colaboradores, grupos, papéis, credenciais de serviço, SSO, branding, auditoria e console de plataforma.                            |

| Indicador             | Evidência ou estado                                                                    |
| --------------------- | -------------------------------------------------------------------------------------- |
| Implementação         | Consolidação e recuperação de acesso W01, W02 integrado e W03 pelo contrato existente. |
| Automação essencial   | Browser Wiki, smoke de instalação/autorização e três checks Foundation no PR #33.      |
| Homologação funcional | Cobertura descartável. Jornada de ambiente real reservada ao FR-01C.                   |
| Segurança real        | Gates e credenciais reais pendentes.                                                   |
| Prontidão produtiva   | Aceite e entrega instalável reservados a FR-01C e FR-01D.                              |

PKG-12 comercial, PKG-11S, PKG-12B, PKG-13, PKG-13S, PKG-14 e PKG-15 permanecem em stand-by.

### FR-01B — Interface definitiva (PKG-UX N2)

| Frente        | Entrega                                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Fundamentos   | Tokens semânticos, componentes, monograma aprovado e tema claro/escuro com preferência local.                                    |
| Estrutura     | Sidebar responsiva, atalhos, foco de busca, navegação e áreas separadas de conta, empresa, conhecimento e canais.                |
| Wiki/editor   | Árvore, pesquisa, leitura e reorganização por teclado. Fluxos existentes de colaboração, publicação e portabilidade preservados. |
| Chat          | Histórico, mensagens, composer e fontes com hierarquia visual. Streaming, cancelamento e operações usam o C4 existente.          |
| Conhecimento  | Fontes e modelos em área própria, com os fluxos existentes de conexão, avaliação e ativação.                                     |
| Canais        | Instalações, testes e vínculo pessoal pelo C6. Notificações e preferências permanecem acessíveis.                                |
| Administração | Índice do console, conta separada e correção da duplicidade do botão SSO.                                                        |
| Acesso        | Identidade aprovada e temas reaplicados ao login, onboarding e demonstração.                                                     |
| Consistência  | Estados e foco compartilhados. Playwright registra Wiki e Chat em desktop/mobile e nos dois temas.                               |

Implementação e evidências automatizadas acompanhadas no PR #33. As capturas ficam no artefato `foundation-smoke`, diretório `artifacts/fr-01b`. Homologação funcional real, segurança em ambiente real e prontidão produtiva permanecem reservadas ao FR-01C/FR-01D. G4 e os pacotes em stand-by seguem conforme FR-01A.

### FR-01C — Validação funcional

| Jornada                 | Resultado e tipo de evidência                                                                                                                                                                                                                                              |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instalação e identidade | Software real em Compose descartável com PostgreSQL. Bootstrap, MFA, usuários, papéis, permissões e isolamento A/B.                                                                                                                                                        |
| Wiki e colaboração      | Software real em navegador e PostgreSQL. Espaços, edição, CRDT, publicação, anexos, importação/exportação. A publicação e a citação real foram reabertas após reinício.                                                                                                    |
| Fontes                  | Pipeline real de publicação, extração, indexação, reprocessamento e retirada. BGE-M3 local com digest fixo; pesquisa semântica encontrou o trecho publicado do runbook. A homologação dos conectores externos permanece bloqueada por ambientes e credenciais autorizados. |
| IA local                | Qwen2.5 1.5B Apache-2.0, manifesto `65ec06548149b04c096a120e4a6da9d4017ea809c91734ea5631e89f96ddc57b` e contagem de tokens do Ollama. Gate C5 aprovado, perfil ativado no laboratório e C4 respondeu com citação do trecho real do runbook.                                |
| Chat                    | Ollama real para resposta fundamentada, SSE, ramificação, exportação Markdown e anexo do README. Conversa e publicação persistiram após reinício. Cancelamento com latência induzida foi validado separadamente com transporte descartável.                                |
| Segurança funcional     | PostgreSQL real, tenants distintos e permissões distintas. Citação e SSE recusados ao outro tenant; após retirada, SSE emitiu revogação e omitiu trechos e citações.                                                                                                       |
| Interface               | Playwright no produto final, em desktop/mobile e nos temas claro/escuro. A prova de inferência real é da API; os cenários visuais usam o ambiente descartável do Foundation.                                                                                               |
| SSO, WhatsApp e Teams   | Protocolos e transportes descartáveis aprovados. Validação externa bloqueada pela falta de IdP, conta/aplicativo Meta e tenant/aplicativo Teams com credenciais e instalações autorizadas.                                                                                 |

O primeiro Qwen abstinha-se em positivos do C5. A instrução passou a explicar `partial` com exemplos, preservando os critérios do gate. A regressão trata classificação interna antes de exportar e retomada SSE com `Last-Event-ID` em operações que atravessam uma janela de streaming.

[Foundation com as jornadas de base](https://github.com/giovanimarin/knowledge-manager/actions/runs/46750855253) · [Ollama real, documento, tokens e persistência](https://github.com/giovanimarin/knowledge-manager/actions/runs/46752603489/artifacts/15544360775). As execuções do head ficam no PR #33. G4 e os pacotes em stand-by mantêm o estado anterior.

### FR-01D — Entrega funcional instalável

Atualização com backup verificado, proteção da chave de identidade, pausa da aplicação durante migração e diagnóstico no README. Regressão direcionada prepara instalação limpa em versão anterior, grava dados pelas APIs, atualiza no mesmo projeto e compara a recuperação num projeto isolado.

| Implementação                                  | Automação essencial                                       | Homologação funcional                                        | Segurança real        | Prontidão produtiva                                                                                        |
| ---------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------ | --------------------- | ---------------------------------------------------------------------------------------------------------- |
| Atualização, diagnóstico e runbook disponíveis | Regressão FR-01D aprovada; Foundation acompanhado por SHA | Instalação prévia, upgrade e recuperação isolada comprovados | G4 permanece pendente | Atualização local verificada. Restauração suspende empresas e revoga sessões até reconciliação autorizada. |

Evidências por SHA no [PR #33](https://github.com/giovanimarin/knowledge-manager/pull/33/checks) e no [workflow de atualização e restauração](https://github.com/giovanimarin/knowledge-manager/actions/workflows/fr-local-delivery.yaml). Os arquivos de ambiente do proprietário permanecem locais. O procedimento conserva Redis durante o upgrade; a restauração recompõe PostgreSQL e objetos.

A [regressão FR-01D aprovada](https://github.com/giovanimarin/knowledge-manager/actions/runs/46759008709) migrou o checkout anterior `1261b08` (v40) para v43 no mesmo projeto Compose. Conferiu chave divergente recusada, arquivo de ambiente e três volumes preservados, login com MFA, Wiki, bytes do anexo e conversa. A recuperação em outro projeto conferiu os registros de identidade, páginas, anexos, conversas e a revogação das sessões.

### FR-01E — Premium Experience e qualidade funcional

O proprietário reabriu a avaliação visual do FR-01B e reproduziu W01 em instalação legada. FR-01E preserva os contratos e mantém o aceite visual com o proprietário. A interface consulta a permissão efetiva para criação de espaços, encaminha para gestão explícita de papéis e mantém as restrições de delegação. A inicialização foi consolidada para setup, upgrade e start. A direção visual usa superfícies Spatial Glass, navegação compacta, profundidade ambiental, transições e preferência por movimento reduzido. Tailwind e shadcn/ui (MIT), Radix (MIT), Motion (MIT) e Lucide (ISC) foram avaliados; esta implementação usa CSS e componentes nativos para preservar a árvore de controles e o lockfile. Inter e Geist servem como preferências locais, com fallback do sistema.

| Implementação                                                                     | Automação essencial                                             | Homologação funcional                                                       | Segurança real   | Prontidão produtiva                                     |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------- |
| Fluxo de inicialização compartilhado, visibilidade W01 e composição Spatial Glass | Regressão descartável aprovada; Foundation acompanhado pelo SHA | Login, MFA, W01 e Wiki no navegador; aceite visual do proprietário pendente | Conserva C1 e G4 | Sujeita à aprovação funcional e visual do proprietário. |

A [regressão FR-01E](https://github.com/giovanimarin/knowledge-manager/actions/runs/46779525528) atualizou PostgreSQL de v40 para v43. O administrador legado preservou o acesso sem receber concessões na inicialização. No navegador, a Wiki ocultou a criação de espaços e a Administração recusou a delegação indisponível. Após autorização explícita do operador da instalação descartável, o navegador confirmou criação, edição, publicação e pesquisa. A regressão também verificou inicializações consecutivas, exclusão mútua e retomada após liberação do bloqueio, chave preservada e recuperação isolada. As capturas incluem desktop e mobile nos dois temas. O operador local continua sendo o caminho excepcional quando a empresa não possui nenhum usuário autorizado a delegar.

#### Autenticação local

Configuração explícita do desafio MFA no login local por senha, preservação de TOTP e do step-up, renovação no navegador com cookie seguro e validade absoluta de até 30 dias. A migração v44 acrescenta a marca de persistência à família de sessão; sessões antigas conservam a política anterior. O avanço e a prova de navegador ficam nos checks do PR #33.

#### FR-01E V2 — Etapa 1, prova de experiência

| Frente    | Entrega                                                                                                                                                                                                                                                                       |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Estrutura | Barra global fixa com organização, módulos, busca, notificações, tema e conta. Wiki e Chat têm painéis contextuais independentes, recolhíveis e redimensionáveis no desktop.                                                                                                  |
| Wiki      | Biblioteca e árvore por espaço, favoritos e recentes no perfil deste navegador, leitura e editor, ações auxiliares em painéis modais. As listas usam documentos autorizados pela API atual.                                                                                   |
| Chat      | Histórico e pesquisa no painel contextual, área de conversa separada e composer. Turnos e referências continuam usando C4.                                                                                                                                                    |
| Design    | Spatial Glass, Inter variável (OFL-1.1) e Lucide (ISC). Componentes nativos com foco e teclado e CSS para o layout e as transições. Tailwind, shadcn/ui, Radix e Motion foram avaliados para a etapa; React, CSS e dialog nativo atendem aos controles e efeitos desta prova. |

A prova usa as APIs reais do Compose descartável. A execução de navegador registra Biblioteca, Editor e Chat, com estados vazios e preenchidos, em 1440×900, 1920×1080 e celular, nos temas claro e escuro. Capturas e gravação são publicadas no artefato `fr-01e-v2` dos [checks do PR #33](https://github.com/giovanimarin/knowledge-manager/pull/33/checks).

A etapa 2 aguarda o aceite visual explícito do proprietário. Os módulos restantes permanecem acessíveis pela barra global com as interfaces existentes. G4 e os pacotes em stand-by seguem conforme FR-01.

#### FR-01E V2 — Etapa 2, descoberta e experiência de valor

A barra global e os painéis contextuais da etapa 1 são a base aprovada. A página inicial usa a ordem real de atualização da Wiki e as fontes acessíveis ao administrador. Conhecimento separa Inteligência, Fontes e Configurações. A ajuda pesquisável em português descreve as operações disponíveis. A avaliação visual e de experiência permanece com o proprietário.

| C9/U9 (PKG-13)                 | Dados disponíveis                                                                           | Delta reservado                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Lacunas e perguntas frequentes | Turnos, abstenções, feedback, documentos e citações já persistem nos pacotes de Chat e RAG. | Agregação por pergunta e espaço, autorização de cada amostra, anonimização e revisão humana.         |
| Cobertura e qualidade          | Estado de fontes, perfis de indexação, avaliações de modelos e referências verificáveis.    | Índice versionado de saúde e cobertura por espaço, com denominadores, evidências e regras de acesso. |
| Oportunidades de melhoria      | Publicação e revisão da Wiki, auditoria e feedback de conversas.                            | Achados e fila C9 com responsável, prazo, decisão e trilha de evidências.                            |

As abas de Inteligência deixam explícita a indisponibilidade dos indicadores ainda sem implementação. A antecipação do PKG-13 exige autorização específica. Os pacotes comerciais permanecem em stand-by.

## Decisões do proprietário — 27/12/2026

- **Modelo de IA na instalação do proprietário.** Autorizado ativar modelo de IA na instalação do proprietário, fora do ambiente descartável, só com modelo local via Ollama. O bloqueio continua para clientes, modelos remotos e conectores.
- **Prioridade.** Primeiro, resposta escrita pela IA com fonte. Depois, conhecimento de qualquer origem e, em seguida, entrada do cliente.

O escopo do produto está em [O que o produto faz](PRODUCT.md#o-que-o-produto-faz).

### Decisão do proprietário — resposta com fonte e autonomia técnica (2026-12-27)

- Prioridade: [roadmap funcional](ROADMAP-FUNCIONAL.md), nesta ordem. A jornada 01 é retomada na fase 3.
- Autorizada a ativação de modelo de IA na instalação do proprietário, fora do ambiente descartável, só com modelo local. O bloqueio continua para clientes e modelos remotos.
- As decisões técnicas e as execuções no ambiente `km-dev` são do agente, que pode concluir várias features na mesma sessão. O proprietário decide produto e negócio e aceita cada fase.

## Fase 1 — resposta de verdade (roadmap funcional)

### IA local por configuração do operador e busca por significado (2026-12-27)

Decisão do proprietário: usar o Ollama já instalado na máquina, e não um contêiner. Liberação por lista exata de organizações, vazia por padrão, só para Ollama e chat web.

- **Ponte.** `scripts/ollama-bridge.mjs` atende um socket Unix montado em API e worker. Aceita só `/api/generate` e `/api/embed`, só os modelos configurados, e não registra perguntas nem documentos. A rede do Compose continua sem saída.
- **Regra única.** `apps/api/src/knowledge/rollout.ts`. Uma entrada malformada esvazia a lista. Teste de conexão, avaliação, ativação, opções do chat e geração passam por ela. Modelos remotos seguem restritos ao laboratório descartável.
- **Fluxo de instalação.** `make ai-enable ORG=<id>` confere Ollama e modelos, inicia a ponte, cria o índice semântico, executa a avaliação sintética e só ativa o modelo aprovado. `make start` repete a preparação e respeita um modelo desativado pela administração. A configuração fica em `~/.local/state/knowledge-manager/<projeto>`, fora do repositório e sem segredos.
- **Placa de 6 GB.** O modelo de respostas usa a placa. O `bge-m3` roda no processador para não disputar memória.

| Evidência em `km-dev` | Resultado |
| --- | --- |
| `make ai-status` antes da liberação | `IA local: desligada` |
| Primeira avaliação do `qwen2.5:7b` | Reprovada por defeito da checagem de números em inglês. O modelo não foi ativado |
| Avaliação após a correção | 8 de 8, modelo ativo. O `qwen3.5:4b`, adotado depois, também passou com 8 de 8 |
| Indexação de 66 documentos (1.576 trechos) | 242 s, sem falhas |
| `node --test tests/local-ai.test.mjs` | Lista vazia, organização fora da lista, provedor remoto, canal e ponte recusados |

### Resposta escrita, recusa, tela, avaliação e tempo (2026-12-27)

**Como a resposta é feita.** O modelo devolve cada afirmação com a fonte e a cópia literal do trecho. O servidor descarta cópia que não existe no trecho e número que não consta nela. Depois há duas leituras separadas: a primeira vê só a pergunta e o trecho e diz se a resposta está ali, e a segunda confere se a afirmação é fiel ao trecho. Sem afirmação confirmada, o chat recusa.

**Decisões e motivos**
- **Modelo `qwen3.5:4b`** (Apache-2.0). Na bancada de 32 casos genéricos, foi o que barrou todos os erros e o único que cabe inteiro na placa. `qwen2.5:7b` trocava o assunto de números, `qwen3:4b` recusava demais, `qwen3:8b` errou mais e não cabe inteiro, `ministral-3:8b` não terminou no tempo.
- **Leitura às cegas.** Três versões de um revisor que via a afirmação continuaram aceitando frases bem escritas sobre o item errado. A abordagem foi trocada.
- **Frase inteira.** A busca corta blocos longos, às vezes no meio da frase. Os vizinhos do trecho agora entram no contexto e na conferência.
- **Fontes lidas.** Todas ficam registradas no servidor. Perder acesso a qualquer uma esconde a resposta, e a lista não é enviada à tela.
- **Sem estado de contradição no modelo local.** Conflito entre fontes é item da fase 4.
- **Tempo.** Até 120 s por resposta e 5 min de reconexão da tela. O conjunto de conexões da API passou de 4 para 8, porque uma resposta ocupa conexão durante a geração.
- **Teste de modelo.** Não segura mais a trava da organização e para se a pessoa perder a permissão.

**Aviso "esta fonte mudou".** Uma resposta antiga abre com o aviso quando a publicação foi substituída por outra na mesma operação. Retirada, vencimento, lixeira, negação da origem, anexo bloqueado e perda de acesso continuam escondendo. Compartilhar e exportar exigem fontes atuais.

**Medições.** Perguntas, fatos e metas congelados no commit `40ae40b` e nunca alterados. Resultados e motivo de cada conferência em `contracts/fixtures/answers/results/`. A conferência por leitura foi feita pelo agente, não por uma pessoa.

| Medição | Citações válidas | Recusas corretas | Perguntas respondidas | Meta (95% e 90%) |
| --- | --- | --- | --- | --- |
| 1ª, 30 perguntas | 11/13 (84,6%) | 11/12 (91,7%) | 12/18 | Não atingida |
| 2ª, 30 perguntas | 15/16 (93,8%) | 12/12 | 14/18 | Não atingida |
| Controle 1 | 13/14 (92,9%) | 13/14 (92,9%) | 12/16 | Não atingida |
| **3ª, 30 perguntas** | **16/16 (100%)** | **12/12 (100%)** | 14/18 | **Atingida** |
| Controle 2 | 14/15 (93,3%) | 14/14 (100%) | 13/16 | Citações abaixo |
| 4ª, repetição de estabilidade | 16/16 (100%) | 11/12 (91,7%) | 14/18 | Atingida |
| 5ª, código final | 16/16 (100%) | 12/12 (100%) | 14/18 | Atingida |

As correções usaram só `public-docs-tuning-v1.json`, erros gerais observados e casos genéricos. Cada conjunto de controle foi escrito antes das correções que mediu. Tempo por resposta: mediana entre 10 e 13,5 s e máximo de 26,9 s nesta máquina.

**Erro encontrado na repetição.** Uma pergunta da 4ª medição terminou em erro. O segundo fator vale 10 minutos e, quando vencia no meio de uma resposta, o turno falhava. Reproduzido, corrigido com uma nova tentativa que autoriza tudo outra vez, e confirmado na 5ª. Falhas do chat agora registram a causa, sem conteúdo. Ainda sem teste automático próprio.

**Isolamento.** `node scripts/answer-evaluation.mjs isolate` passou nos 12 pontos com duas organizações reais do `km-dev`. O `revisor-isolamento` encontrou que uma organização fora da lista podia pedir o índice semântico local. Corrigido e coberto por teste.

**Limites conhecidos**
- Cerca de uma em cada cinco perguntas com resposta ainda é recusada.
- Três afirmações por resposta aumentam o risco de misturar regras, como no caso E07.
- As respostas variam um pouco entre execuções. A variação vista foi para mais recusas.
- PDF longo, outro idioma e muitos usuários ao mesmo tempo não foram medidos.

**Estado do ambiente.** IA ligada só na organização do proprietário no `km-dev`. As duas organizações de ensaio estão suspensas, com os dados preservados. Próximo passo: aceite do proprietário. A fase 2 não começou.

## Fase 2 — conhecimento de qualquer origem (2026-12-28)

**Aceite.** O proprietário aceitou a fase 1 em 28/12/2026 e autorizou a fase 2.

**Decisões do proprietário.** GitHub com repositórios públicos e privados, só leitura, só na organização dele. Bucket do Google Cloud Storage. Teams fica no radar. Levantamento posterior: o Meet grava transcrições no Google Drive, não em bucket. Ler o Drive é acesso novo e aguarda decisão.

**Como funciona**
- **Documento de fonte.** É uma linha de `wiki_pages` com `source_id`. Herda permissões, versões e revogação do espaço, e não aparece nem pode ser alterado em nenhuma rota da Wiki ou do editor.
- **Liberação.** `KM_SOURCE_TENANTS`, lista exata e vazia por padrão, por `make sources-enable`. Enviar arquivo não depende dela.
- **Antivírus.** ClamAV em serviço sem rede. As assinaturas vêm de outro serviço, que não vê os arquivos. Sem veredito, nada é publicado.
- **Saída à internet.** `scripts/source-gateway.mjs` conhece só os endereços do GitHub e do Google, não segue redirecionamento e não registra conteúdo nem chave.
- **Perda de acesso na origem.** Chave recusada, repositório removido, ramificação ausente ou origem grande demais escondem o conteúdo de busca, citação e respostas antigas. O acesso só volta depois de uma leitura de conteúdo bem-sucedida.
- **Arquivo apagado na origem** é apagado aqui na leitura seguinte.
- **Espaço com aprovação obrigatória** não recebe fontes diretas, porque nele outra pessoa precisa revisar cada versão.
- **Citação de página.** Um trecho que cobre várias páginas cita o intervalo, nunca uma página errada.
- **Permissão por grupo.** Documentos com mesmo lugar, classificação e fonte, sem regra própria, são autorizados uma vez. Ver `decisionGroups` em `identity/policy.ts`.

**Evidências no `km-dev`**

| Verificação | Resultado |
| --- | --- |
| Chat sobre PDF enviado, `pgvector/pgvector` e transcrição em `gs://cloud-samples-data/speech` | As três respondidas com o original citado, em 13 a 14 s. Pergunta sem resposta recusada |
| `scripts/sources-integration.mjs` | Envio, antivírus, página citada, isolamento, restrição por documento, versão nova e exclusão |
| Origem negada, de volta, esvaziada, chave recusada e desconexão | Conteúdo e respostas antigas escondidos e devolvidos como esperado |
| `tests/sources.spec.ts` | Da página inicial à resposta, sem abrir a Wiki |
| 301 arquivos em sequência | 301 aceitos em 10 s |
| Busca com cerca de 600 documentos e 4 mil trechos | De 12,7 s para 1,3 s. Cinco ao mesmo tempo, até 2,0 s |
| PDF de 300 páginas cheias | Disponível em 242 s. Frase da página 212 achada e citada em "Páginas 212 a 213" |
| Permissão por grupo comparada à individual | 80 comparações com regras variadas, nenhuma diferença |
| `pnpm verify` | 125 testes, nenhuma falha |

**Regressão da fase 1.** As 30 perguntas foram repetidas com o código novo: 30 de 30 respostas e citações idênticas às da rodada aceita. Citações 16/16, recusas 12/12, com resposta 14/18, mediana de 11,4 s.

**Defeitos achados nos ensaios e corrigidos**
- Travas em ordem inversa entre envio e trabalhador recusavam envios simultâneos.
- O indexador fazia um documento a cada 0,65 s, e um documento longo segurava a fila da organização. Agora segue enquanto há fila e prepara documentos longos em partes de 15 s.
- O `revisor-isolamento` achou arquivo apagado na origem ainda respondendo, nomes visíveis com restrição no documento e troca de arquivo sem permissão nele. Corrigidos e cobertos pelo ensaio.

- Segunda revisão, sobre permissão por grupo e fila: nenhum vazamento. Três ajustes: falhas não se acumulam entre partes, a limpeza não espera a fila inteira, e uma conexão pausada durante a leitura não publica.

- Revisão automática do commit: cinco pontos médios corrigidos. Restrição de documento some com o arquivo e agora volta com ele (migração 46). Aprovação e saída de quem enviou são reconferidas ao publicar. Assumir uma conexão pede segundo fator. Apagar fonte ou espaço respeita regra que nega acesso a um documento.
- A busca recalculava as palavras de cada trecho e passava do limite de 1,5 s do banco com a máquina ocupada (erro 503). As palavras agora ficam guardadas, e a relevância só é calculada quando há correspondência.

- Defeito anterior à fase 2: suspender uma organização apagava o índice dela, e religar não o refazia. Agora o índice fica guardado, sem nada pesquisável enquanto suspensa.
- O CI com leitor de imagens mostrou que uma página ilegível ficava de fora sem aviso. Agora ela é contada.
- A regra de permissão é a mesma na API e no worker (`policy-effects.ts`). Quem enviou precisa ainda poder publicar no momento em que o arquivo fica pronto.

**Não validado**
- Repositório privado e bucket privado com chaves reais. A troca de chave por acesso foi testada só com respostas simuladas.
- Transcrição real de reunião em bucket. O arquivo público usado é uma transcrição de fala curta. O formato de reunião (VTT, com quem fala e horário) foi testado por envio.
- Muitas pessoas ao mesmo tempo e fontes perto de 500 arquivos.

**Aceite.** O proprietário aceitou a fase 2 em 28/12/2026 e decidiu:
- Conexão de quem saiu ou perdeu a permissão sai das respostas depois de 24 horas sem conferir a origem. Volta quando alguém assume e a origem confirma o acesso.
- Espaço com aprovação obrigatória continua sem aceitar arquivos nem conexões diretas. Uma conexão pausada só por esse motivo mantém o que já foi lido.
- Ler o Google Drive está autorizado, para as transcrições do Meet.

**Leitor do Google Drive**
- Conta de serviço com a pasta compartilhada como leitor. Escopo `drive.readonly`, o menor que lista a pasta e exporta documentos. O leitor só alcança o que foi compartilhado com a conta.
- Documentos do Google são exportados com os títulos, onde a transcrição do Meet guarda os horários.
- O arquivo é identificado pelo código do Drive. Nomes mudam e se repetem, e a restrição precisa seguir o arquivo. O `revisor-isolamento` apontou o risco antes do envio.
- Limite de pedidos e listagem incompleta não contam como perda de acesso nem como arquivo apagado.
- `scripts/sources-worker-integration.mjs`, também no CI: prazo de 24 horas, volta após leitura confirmada e restrição em arquivo renomeado.
- No `km-dev`, o caminho chega ao Google, que recusa a chave falsa, e a tela mostra o motivo. **Não validado:** pasta e transcrição reais, por falta de chave.
- O teste de tela mostrou que o painel lateral não rolava no celular, e o botão "Conectar" ficava inalcançável. Corrigido para todos os painéis.

**Limites conhecidos**
- PDF digitalizado sem texto não é lido. Páginas sem texto ficam de fora, com aviso.
- Versões antigas de arquivos ocupam o armazenamento, de 50 MB por organização no padrão.
- Um PDF de 300 páginas cheias leva cerca de 4 minutos para ficar disponível.
- Restrição de documento acompanha o arquivo que volta com o mesmo nome ou, no GitHub e no envio, com o mesmo conteúdo. Arquivo renomeado e alterado ao mesmo tempo entra só com as regras do espaço.

## Fase 3 — entrada sem ajuda (28/12/2026)

**Entregue**

- Convite por link com papel. Lista de pendentes, reenviar (o link anterior deixa de valer) e cancelar. Validade de 24 horas, uso único.
- O papel do convite segue a regra da concessão direta: ninguém dá mais do que tem. No aceite, quem convidou precisa continuar podendo dar o papel. Sem isso, um convite sobreviveria à perda de permissão.
- A API informa em `code` o que falta (`step_up_required`, `authenticator_required`, `already_member`, `role_not_delegable`, `member_limit`). O código só é pedido a quem teria permissão depois dele. A tela pede em um único ponto (`step-up.tsx`) e repete a ação.
- Primeiros passos na página inicial, conforme o papel. Somem quando não resta nada.
- "Publicar" no documento, com aviso de rascunho e de mudanças não publicadas. Só publica o texto que está na tela.
- Pessoas, convites, empresas e auditoria em tabela, com estados e eventos em português.
- Área "Avançado" para modelos, busca por significado, avaliação, conectores antigos, criação de papel, credenciais de serviço e opções técnicas do Chat.
- Arquivo do Drive presente em duas pastas conectadas do mesmo espaço fica em uma cópia só, para que a restrição alcance o arquivo.

**Evidência**

- `tests/entry.spec.ts` no `km-dev`, em organização nova com IA local: convite, código, link trocado, senha, página inicial, publicação, resposta com fonte e colega sem acesso, que recebe "Não encontrei" e não vê o documento.
- `scripts/identity-integration.mjs`: papel, reenvio, cancelamento, vencimento, outra organização, papel acima do permitido e perda de direito de quem convidou.
- Revisão do `revisor-isolamento` sem elevação de privilégio nem vazamento. Os quatro problemas menores foram corrigidos.

**Limites conhecidos**

- O link usa o endereço aberto por quem convida. Em `127.0.0.1`, só abre no mesmo computador, e a tela avisa.
- O produto não envia e-mail: a pessoa copia o link e manda.
- Papel com exigência própria de segundo fator por recurso não mostra o pedido do código.
- Pedir revisão de um documento ainda exige o identificador do revisor.

**Não validado:** uso por uma pessoa de fora do projeto, sem orientação.

**Aceita pelo proprietário em 28/12/2026.** A fase 4 vem antes da validação dele com um projeto próprio.

## Fase 4 — histórico e conflitos (28/12/2026)

**Entregue**

- O texto de cada versão publicada fica guardado (`infra/v47-up.sql`). O worker também lê as versões anteriores à atualização, em lotes curtos.
- Resposta antiga cuja fonte mudou mostra a versão usada e a atual, com as mudanças lado a lado.
- "O que mudou e quando": textos e datas vêm do servidor, e o modelo só escolhe quais mudanças interessam. Pergunta sem assunto lista as mudanças recentes, sem modelo.
- Conflito no Chat: depois de verificada a resposta, até dois outros documentos próximos são lidos à parte e comparados. As duas fontes aparecem com o que dizem e com as datas.
- Situação do documento: vigente, substituído ou em conflito. Substituído sai das respostas novas, continua na pesquisa com o rótulo e pode voltar.

**Decisões**

- Versão retirada ou vencida encerra o histórico, e rascunho nunca entra. Senão o histórico desfaria uma retirada.
- Marcar ou resolver conflito exige publicar os dois documentos, porque muda a situação de ambos. Substituir exige publicar o que sai.
- Conflito visto pelo Chat não é gravado sozinho: uma pessoa decide.
- O nome do outro documento só aparece a quem pode lê-lo. O rascunho criado de uma resposta não copia esse nome.
- "O que mudou" funciona só no Chat web, porque os canais têm regras próprias de público.
- A limpeza do índice corre em transação separada. Junto, ela segurava a trava de edição e publicar logo depois dava erro 503.
- Texto malformado é corrigido antes de guardar a versão. Uma versão que não possa ser guardada não trava as demais.
- O resumo de uma fonte conectada é lido depois da lista de arquivos. O CI mostrou "processando" com todos os arquivos prontos.
- Pedidos de leitura da mesma pessoa andavam em fila, porque cada um travava a sessão dela. Com o banco ocupado, a tela passava do limite e dava 503 (defeito anterior à fase 4). As leituras de Wiki, editor e fontes agora conferem a sessão no começo e no fim, como o Chat já fazia. A lista de conversas foi de cerca de 1.300 ms para até 41 ms sob a mesma carga.
- A conferência do fim aceita sessão renovada ou código confirmado no meio da leitura. Sessão revogada continua recusada.

**Evidência**

- As 30 perguntas da fase 1: 14 respostas, 16 recusas, 16 de 16 citações abrem e constam no original, nenhum conflito falso. As recusas são as mesmas de antes.
- Comparador de conflitos, por par de documentos: 20 de 20 no ajuste e 11 de 12 em pares separados. Em cinco pares do tipo "duas proibições iguais", 4 acertos.
- A pergunta S08 deu um conflito falso na primeira medição e levou a um ajuste. Para conflitos, ela deixou de ser medição independente.
- `scripts/history-integration.mjs`, também no CI: outra organização, permissões, versão retirada, substituição e arquivo com duas versões.
- `scripts/session-reading-integration.mjs`, também no CI: renovação, código e revogação durante a leitura. Falhava antes da correção.
- `answer-evaluation.mjs isolate`: 13 de 13 pontos, agora com a resposta sobre mudanças.
- `tests/history.spec.ts` e `tests/chat-answer.spec.ts` no navegador, com IA local.
- O `revisor-isolamento` apontou seis problemas, todos corrigidos. O mais sério era o nome de um documento restrito ir para o rascunho.

**Limites conhecidos**

- O Chat pode deixar passar um conflito, porque compara no máximo dois outros documentos, e às vezes avisa sem necessidade.
- A data mostrada é a da publicação no produto, não a do documento na origem.
- Assunto removido por completo pode não ser encontrado pela pergunta. Ele aparece no histórico do documento.
- O histórico respeita a retenção do espaço, de 365 dias no padrão.
- Tempo de resposta: mediana de 15,7 s nas perguntas com resposta, contra 13,6 s na fase 2. O máximo foi de 33 s.
- Religar a IA de uma organização refaz o índice por significado. Até terminar, o Chat recusa perguntas que saberia responder. Com 1.439 trechos levou menos de 20 minutos.
- Em organização com muitos documentos, abrir a árvore da Wiki e a lista de fontes leva cerca de 1 s.

**Não validado:** uso com documentos reais do proprietário e com muitas pessoas ao mesmo tempo.

## Fase 5 — lacunas que viram conhecimento (28/12/2026)

**Entregue**

- No Chat, "Enviar a quem conhece o assunto" aparece quando não há resposta ou quando a pessoa a avalia como pouco útil. Ela confere o texto e o espaço antes de enviar.
- Perguntas que a mesma resposta atende ficam juntas. A proximidade de significado escolhe até três candidatas e o modelo local decide. Sem IA, só junta texto igual.
- A pergunta vai para quem cuida dos documentos mais próximos. Sem documento próximo, vai para quem mais publica no espaço.
- "Conhecimento › Lacunas de conhecimento": responder, encaminhar, juntar, separar, encerrar com motivo, aprovar ou devolver.
- A resposta é um rascunho comum da Wiki. Depois de publicada, entra na base e quem perguntou é avisado.

**Decisões**

- Nada sai da conversa sozinho. O AL-11 pede privacidade das conversas, e falta de resposta pode ser falta de acesso.
- Quem responde não vê a autoria, nem pela auditoria. Quem pergunta não fica sabendo que outra pessoa já perguntou.
- O estado da lacuna vem do documento: sem ele, aberta; sem publicação, em aprovação; publicado, respondida. Publicar pela Wiki também resolve, e apagar o documento reabre.
- Espaço com aprovação obrigatória pede outra pessoa, que não tenha editado o texto. Nos demais, quem publica pode aprovar a própria resposta, senão uma organização de uma pessoa não teria como usar.
- O modelo roda antes de qualquer trava. A gravação confere tudo de novo, em transação curta.
- O título do rascunho não vem preenchido com a pergunta, porque quem lê o espaço vê os rascunhos.

**Evidência**

- `scripts/question-grouping-evaluation.mjs`: 19 de 20 em pares separados, nenhuma união errada, 2,3 s por comparação. No ajuste, 30 de 32, contando as duas ordens de cada par.
- `scripts/gaps-integration.mjs`, também no CI: outra organização, papéis, autoria, rascunho, aprovação, perda de acesso, envio e retirada simultâneos, documento apagado.
- `tests/gaps.spec.ts` no navegador, com três pessoas e IA local: "vale-refeição" e "VR" reunidas, respondidas, aprovadas e citadas no Chat.
- O `revisor-isolamento` leu o código, não achou vazamento entre organizações e apontou onze problemas. Dez foram corrigidos; o restante está nos limites.
- `infra/migrate.sql` não reconhecia a migração nova na segunda instalação. Corrigido, e `tests/migrations.test.mjs` cobre todas as versões.

**Limites conhecidos**

- Pode deixar separadas duas perguntas iguais. Dá para juntar na tela.
- Só pelo Chat web. Pergunta feita por canal externo não tem o botão.
- O produto não envia e-mail: o aviso fica em Notificações.
- Em equipe muito pequena, dá para deduzir quem perguntou pelo assunto.
- Pelo editor da Wiki, uma pessoa que escreveu ainda pode aprovar o próprio texto se outra pedir a revisão a ela (anterior a esta fase).

**Não validado:** perguntas reais, muitas pessoas ao mesmo tempo e organização com centenas de lacunas abertas.

## Opções à mostra, ainda desabilitadas (28/12/2026)

Pedido do proprietário: mostrar o que poderá ser configurado, sem permitir o uso. `apps/web/src/options.tsx` reúne a lista e aparece em Modelos de IA, Conectores externos e Integrações. A janela "Conectar uma fonte" lista as mesmas origens, desabilitadas.

- O formulário de cadastro de WhatsApp e Teams saiu da tela, porque guardava uma credencial sem uso possível. A API continua igual.
- A tela só informa. Quem recusa o que não está liberado continua sendo o servidor.
- Evidência: `tests/fr-v2.spec.ts` confere no CI que os botões estão desabilitados. `tests/sources.spec.ts` passou no `km-dev`.

## Arquivos de qualquer tamanho (28/12/2026)

Pedido do proprietário: aceitar arquivo de qualquer tamanho, quebrar em segundo plano e mostrar o que foi feito e se já está na base. Também entrou o Google Chat, desabilitado, em Integrações.

**Decisões**

- O navegador envia em partes de 4 MB (`/v1/sources/uploads`). Cada parte confere de novo o dono e a permissão. O conteúdo só ganha identidade depois de lido por inteiro, então as restrições por conteúdo são reaplicadas nesse momento, antes de publicar.
- O worker lê o PDF em blocos de 50 páginas e guarda cada bloco. Uma queda não recomeça a leitura. O prazo para outro processo assumir é de 90 s.
- Os trechos respondem pelas palavras assim que o arquivo é dividido. A busca por sentido entra aos poucos, do começo para o fim.
- A migração 51 guarda uma forma curta de cada vetor. Ela escolhe 600 candidatos, e só eles são comparados por inteiro. As permissões continuam aplicadas antes da escolha.
- O PDF é lido do disco em pedaços de 32 KB. Com 256 KB, a abertura carregava um pedaço por página e a memória passava de 1,9 GB.
- Cada parte baixada do original fica na auditoria, porque qualquer parte revela conteúdo.

**Evidência**

- `scripts/large-files-integration.mjs`, também no CI: ordem das partes, outra organização, permissão retirada no meio, ameaça, disco cheio, restrição que segue o conteúdo, troca durante o preparo e exclusão.
- `tests/large-files.spec.ts` no `km-dev`: envio retomado, etapas na tela, original idêntico, capturas claro e escuro em 1440 e 390.
- PDF de 1.069 MB e 2.000 páginas: 23 s de envio, 102 s de antivírus e 417 s de leitura, incluindo uma reinicialização do worker no meio e cerca de 5 min da espera antiga. Um arquivo pequeno enviado junto ficou pronto em 13 s.
- Leitura isolada de um PDF de 560 MB e 1.000 páginas: pico de memória de 885 MB antes e 255 MB depois dos pedaços menores.
- Forma curta dos vetores: 99,8% dos mesmos 30 trechos mais próximos em 40 consultas; no pior caso, 28 de 30.
- O `revisor-isolamento` não achou vazamento entre organizações e apontou cinco falhas, todas corrigidas: restrição perdida ao excluir um envio ainda não lido, download sem registro, fila do navegador após troca de pessoa, andamento preso ao trocar o arquivo e ordem de travas na exclusão.

**Limites conhecidos**

- Com cerca de 20 mil trechos em uma organização, a pesquisa ainda leva perto de 2 s no `km-dev`. O vetor da pergunta é calculado no processador.
- O preparo faz cerca de 2,6 trechos por segundo. Usar a placa dobraria o ritmo, mas ela é dividida com o modelo que responde.
- O acesso se renova só enquanto há envio (veja abaixo). Se a resposta da renovação se perder na rede, o servidor encerra a sessão por segurança, e é preciso entrar de novo e escolher o mesmo arquivo.
- Os demais limites estão no README.

**Corrigido depois da revisão de segurança do commit**

- Uma janela de PDF sem cabeçalho escondia o que estava comprimido. Cada janela agora começa como PDF. Comprovado com o ClamAV real e janelas de 4 MB. As partes de um Office acima de 1,9 GB são examinadas uma a uma (`apps/worker/src/sources/package.ts`).
- O exame tem teto de 15 minutos, e o texto produzido por uma planilha tem limite.
- O espaço em disco é conferido de novo a cada parte, porque outra organização pode tê-lo ocupado.
- Um documento recém-publicado passa na frente do repreparo de uma base inteira. Antes, a troca de índice ocupava 10 s entre um documento e outro.

**Não validado:** documentos reais, arquivo acima de 1,1 GB de ponta a ponta, muitas pessoas enviando ao mesmo tempo e Google Drive com arquivo grande.

**Acesso renovado durante o envio (29/12/2026)**

- Decidido pelo proprietário: renovar sozinho enquanto há arquivo sendo enviado. A renovação ocorre dois minutos antes do fim, em `apps/web/src/identity.tsx`, com a chave só na memória da página. Sem envio, o acesso termina em 10 minutos, como antes.
- Um acesso já vencido não volta por se escolher um arquivo. Um envio já em andamento pode retomá-lo depois de uma queda de rede ou suspensão da máquina, dentro dos prazos do servidor. O servidor mantém os prazos: 30 minutos sem uso e 24 horas desde a entrada. A confirmação pelo autenticador não é estendida.
- `tests/large-files.spec.ts` no `km-dev`: nenhuma renovação antes nem depois do envio, várias durante, e o acesso final continua válido. O teste encurta o prazo na tela; a renovação no servidor é real.
- **Não validado:** um envio real de mais de 10 minutos.
- O `revisor-isolamento` não achou vazamento nem mistura entre organizações. Corrigido: ativar o autenticador esticava o prazo contado pela tela.

## Fase 6 — tudo pela interface (29/12/2026)

Começou antes do aceite das fases 4 e 5, por autorização do proprietário. Nada desta fase foi instalado no `km-dev` ainda. As provas vêm de uma instalação descartável no CI (`scripts/interface-smoke.sh`, job `interface`).

**IA e conectores por empresa (#41 e #42)**

- A liberação fica no banco (migrações 52 e 53) e é consultada a cada uso. As listas antigas entram uma única vez, e cada empresa mantém o modelo que já respondia.
- Um modelo que a administração da empresa retirou não volta sozinho, nem depois de uma atualização. A tela explica e pede outro modelo.
- Um conector religado fica escondido até a origem confirmar. Também não volta se quem conectou saiu ou se o espaço passou a exigir aprovação.
- Evidência: execução 52606661758. Ligar uma empresa não muda a outra; desligar vale para a resposta em andamento; Ollama parado aparece na tela com o resto no ar; GitHub não libera o Drive; `make` usa o mesmo estado.
- Durante as mudanças, a outra empresa manteve navegação, chat e envio de arquivo, sem falhas e com ID e `StartedAt` dos contêineres iguais. Medianas entre as execuções: navegação de 71 a 157 ms, chat de 420 a 1.031 ms, envio de 27 a 58 ms.
- **Não validado:** Ollama e modelos reais nesta versão da ponte, origens reais e a atualização de uma instalação com IA já ligada. O CI usa substitutos.

**Backup com o sistema em uso (#43)**

- Um serviço próprio (`maintenance`) faz a cópia do banco e dos arquivos do mesmo instante, sem parar nada, e confere cada arquivo antes de dizer "pronto". A tela só registra o pedido. A imagem dele não tem o servidor PostgreSQL, por causa de uma falha crítica sem correção em `libxml2`.
- O arquivo é um só, cifrado com `age` para duas chaves: a da instalação e a de recuperação, que o operador guarda. O banco só tem a parte pública.
- Excluir um arquivo durante a cópia vale na hora para todos. O serviço só o apaga do disco depois da cópia.
- Evidência: execução 52616472624, com escrita, envio e exclusão durante três backups. Arquivo danificado, disco cheio, serviço morto e serviço parado têm resultado claro na tela. Restaurar em ambiente vazio confere banco e arquivos.
- Medido na outra empresa, sem backup e durante os três: navegação 71 e 121 ms, busca 116 e 171 ms, chat 418 e 516 ms, envio 29 e 49 ms (medianas). Nenhuma falha, e os cinco contêineres ficaram iguais.
- A atualização de instalação antiga passa a exigir que todos os volumes anteriores continuem e que só os do serviço de backup sejam novos. Este teste estava falhando desde o primeiro envio da #43.
- **Não validado:** volume de dados real do `km-dev`, disco lento e restauração em outra máquina.

**Agenda, cópias guardadas e download (#44)**

- A agenda fica no banco e é lida a cada consulta do serviço de manutenção, por isso uma mudança vale sem reinício. Começa desligada.
- Com a máquina parada por dias, um único backup é feito na volta. O aviso de backup atrasado tolera 25 horas na agenda diária e 169 na semanal.
- A última cópia boa e as marcadas com "Manter" nunca são apagadas, nem depois de uma sequência de falhas.
- Baixar exige confirmação recente e usa um endereço que serve uma vez só. Fica na auditoria.
- Evidência: execução 52624360061, job `schedule`: agenda mudada pela tela cumprida na hora, dois processos com um só backup, arquivo baixado idêntico e tela em claro, escuro, 1440 e 390.
- Medido na outra empresa durante tudo: navegação 74 ms, busca 115 ms, chat 406 ms, envio 28 ms (medianas), sem falha.
- **Não validado:** agenda real por vários dias e arquivo grande baixado por rede lenta.

**Conferir um backup e recuperar páginas e arquivos (#45)**

- O teste abre a cópia em um banco separado e confere banco e arquivos. O sistema continua em uso.
- O administrador da empresa vê só os itens da própria empresa que ele ainda administra. A cópia volta como rascunho, com as permissões de hoje. Na dúvida sobre quem podia ver, vai para "Recuperados do backup", que só ele vê.
- O que foi apagado de vez depois do backup não volta. Repetir o pedido não duplica.
- Conteúdo de conector fica de fora: ele volta pela própria origem.
- Um texto igual ao do original aparece uma vez só na busca. A cópia publicada responde quando o original sai do ar.
- Evidência: execução 52625593819, job `recovery`: backup testado em 2,1 s, cópia danificada apontada, cópia de versão anterior atualizada, isolamento entre duas empresas e recuperação pela tela.
- Medido na outra empresa durante tudo: navegação 89 ms, busca 129 ms, chat 440 ms, envio 33 ms (medianas), sem falha.
- **Não validado:** backup com o volume real do `km-dev`.

**Voltar uma empresa inteira (#46)**

- Tudo é preparado em separado com a empresa em uso. A troca é uma única transação, só com os dados da empresa escolhida. Se algo falhar, nada muda. Ao terminar, ela volta sozinha ao estado em que estava, e as pessoas entram de novo.
- Antes da troca há uma cópia de segurança obrigatória. "Desfazer" volta a ela, e só a última fica guardada.
- Quem perdeu acesso depois do backup continua sem acesso. Página cuja pasta protetora não existe mais não volta, e a tela diz quantas foram. Publicação retirada continua retirada. Conteúdo de conector fica como está hoje.
- Mensagens e tarefas da fila daquela data não se repetem.
- Uma tabela nova com dados de empresa que não esteja na lista faz o teste falhar (`packages/foundation/src/tenant-tables.ts`).
- **Pausa medida:** a empresa esperou 81 ms na volta e 84 ms ao desfazer (execução 52624360061). Em outra execução, 161 e 95 ms. A tela estimava 2 s. A base do ensaio é pequena.
- Medido na outra empresa durante tudo: navegação 85 ms, busca 119 ms, chat 422 ms, envio 29 ms (medianas), sem falha.
- Recuperar a instalação inteira continua por comando, com roteiro no README. Todas as empresas voltam suspensas. `make reactivate ORG=` abre a do operador, e as demais ele reativa na tela. Provado no ensaio de instalação limpa (execução 52625312644).
- O CI achou uma falha real: a migração 57 parava sobre um banco que já tinha o espaço de trabalho da volta. Corrigida.
- **Não validado:** pausa com uma empresa grande.

**Planos e cobrança em modo de teste (#47)**

- Uma empresa nasce de teste, e a marca não muda. O banco recusa fatura, relógio e restrição para qualquer outra.
- Os limites do plano são copiados quando a empresa entra nele. Editar o plano não muda quem já está. Um preço novo vale a partir de uma data e não altera fatura emitida.
- Uma fatura por mês desde a entrada, nunca adiantada. O pagamento fica atrás de uma interface com respostas simuladas: aprovado, recusado e pendente. Nenhum dado de cartão é pedido.
- O primeiro administrador de uma empresa nova recebe também o papel "Financeiro", para enxergar as próprias faturas.
- Evidência: execução 52626962078, job `billing`: pedidos simultâneos e repetidos com uma fatura e um pagamento, empresas antigas com o mesmo plano e limites, cada empresa vendo só o que é dela e o percurso pela tela.

**Falta de pagamento simulada (#48)**

- O relógio simulado é da empresa e só anda para a frente. As etapas começam nos dias 1, 5, 10, 15 e 30 e podem ser mudadas na tela.
- O motivo "atraso" é separado do motivo "operador". Pagar não reativa quem o operador suspendeu, e reativar não contorna o atraso.
- Somente leitura recusa no servidor toda alteração, inclusive no editor já aberto, por conta de serviço, SSO, canal e tarefa em segundo plano. Continuam consulta, exportação, tela de cobrança, sair e retirar acessos.
- Os administradores veem a data da próxima etapa, como pede a issue. Valores, só quem tem o papel "Financeiro". As demais pessoas veem um aviso simples.
- Em somente leitura os conectores param de conferir a origem. Depois de 24 horas sem conferência, o conteúdo deles se esconde, para não mostrar o que já foi retirado lá. Ele volta após o pagamento, quando a origem confirma.
- O `revisor-isolamento` não achou vazamento entre empresas. Corrigidos: entrada de pessoa nova por SSO e canal, aviso perdido, envio pela metade apagado, disputa de travas e retiradas de acesso que eram recusadas.
- Evidência: execução 52626962078, job `late`: do vencimento à suspensão e de volta, na API e na tela, em 49 s, com nada apagado e tudo na auditoria. Outra empresa durante o ensaio da API: navegação 86 ms, busca 132 ms, chat 453 ms, envio 33 ms (medianas), sem falha.
- **Não validado:** canais, SSO e conectores reais durante o atraso. O bloqueio deles foi conferido no código, sem ensaio de ponta a ponta.

## Reparos da Wiki (31/12/2026, PR 50)

Pedido do proprietário, sobre a ponta da Fase 6. Os sete problemas foram reproduzidos no `km-dev` antes da correção.

- **Formulário simples:** envia `edits`, cada um com os blocos que cobre. O servidor não toca em bloco que nenhum trecho cita (`apps/api/src/wiki/block-text.ts`). Quem ainda manda o texto inteiro (`content`) passa por uma comparação de linhas que preserva id, tipo, marcação e endereço. Os limites valem para o pedido inteiro.
- **Rascunho e editor ao mesmo tempo:** o formulário acompanha o editor. Um trecho mudado nos dois lados aparece em aviso, com o texto da pessoa, e trava o salvar até ela decidir.
- **Leitura:** `block-view.tsx` serve ao documento e ao editor. O conteúdo é sempre texto do React; endereço só abre em `https`; diagrama é imagem.
- **Comentário com respostas:** excluir limpa o texto e o histórico e mantém o lugar (`body=''`), para não apagar a resposta de outra pessoa. A lápide impede que a volta de uma empresa traga o texto de novo. Sem migração.
- **Relação:** pode ser excluída dos dois documentos, mas exige poder editar também a origem.
- **Lixeira:** gerir os acessos mostra o item; o título exige também poder ler.
- **Outros erros corrigidos:** mudança de política do espaço sem auditoria; comparação de versões acusava diferença em bloco igual; `blocks` pela API perdia o tipo; erro escondido atrás do painel aberto; decisão de revisão oferecida a quem não é o revisor; seta do diagrama invisível no tema escuro; `ws` com avisos graves de segurança (8.23.4).
- **Provas:** `tests/wiki-blocks.test.mjs`, `scripts/wiki-actions-integration.mjs` (duas empresas e pessoa sem acesso), `tests/wiki-repairs.spec.ts` e o caso novo em `scripts/restore-integration.mjs`.
- **Não validado:** a versão corrigida instalada no `km-dev`, que espera autorização para atualizar.
