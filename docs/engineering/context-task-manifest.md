# Manifesto — engenharia de contexto mínimo

- Tarefa: engenharia-contexto-minimo; prioridade 1; documentação, sem implementação funcional. Base solicitada: `feat/pkg-06`; ref local disponível `origin/feat/pkg-06` = HEAD inicial `0492d111dda11f81f4db1f980399b5bb9438e900`. Branch existente `km-auto/issue-21`, inicialmente limpa. Nenhuma consulta remota; atualidade remota desconhecida. Último head integralmente validado desta tarefa: desconhecido; PROGRESS registra evidências anteriores e pendências PKG-06, não aprovação automática do HEAD atual.
- Resultado: protocolo seletivo, manifesto reutilizável, mapa observado e instruções por domínio. V1 integral preservada, AL-09 e demais adiamentos intactos. PKG-05 permanece sob gate parcial, G4 separado; esta tarefa não aceita pacote funcional.
- Rastreabilidade: tarefa transversal de engenharia, sem RF funcional novo. [PKG-00B](../packages/PKG-00B.md), [contratos verificáveis](../specification/contracts.md#contrato-verificável-antes-da-implementação), [decomposição](../specification/traceability.md#decomposição-obrigatória-por-pacote), [qualidade](../specification/quality.md) e [AGENTS](../../AGENTS.md) fundamentam o processo. Decisões → RF → operação/permissão existentes são referenciados no mapa e serão preenchidos por operação em futuras tarefas; nenhum contrato normativo é reescrito.
- Leituras: PROGRESS (estado PKG-06 e deltas), PKG-06, PRODUCT, ROADMAP, PKG-00/00B e cinco decisões de escopo para reconciliação; gate parcial, qualidade, imports/símbolos reais, teste AST e scripts declarados no package.json/workflow. Esta leitura de implantação do protocolo não estabelece releitura global em toda tarefa.
- Caminhos permitidos: `AGENTS.md`; novos `docs/engineering/*.md`; novos `apps/api/src/{identity,wiki,editor,ingestion,knowledge}/AGENTS.md`, `apps/worker/AGENTS.md`, `apps/web/AGENTS.md`, `packages/foundation/AGENTS.md`. Apenas Markdown de engenharia/instruções. Logs locais sanitizados em `artifacts/context-minimum/` (ignorados pelo Git).
- Vedados: código funcional, contratos normativos, políticas de segurança, workflows/gates, PROGRESS, roadmap/escopo, credenciais, orquestrador, PRs existentes e executor Ubuntu. Sem rede, downloads, serviços pagos, commits, pushes, merges. Não criar PR remoto nesta execução; solicitação de draft contra feat/pkg-06 depende de execução posterior autorizada com rede/commits/push. Não mudar target de PR existente.
- Dependências: código/contratos existentes inventariados no mapa; sem migração nem alteração de API. Documentação não modifica executor instalado no Ubuntu; atualização separada com homologação é necessária para qualquer mudança nesse executor.

| Aceite | Positivo | Negativo | Validação/evidência |
| --- | --- | --- | --- |
| Leitura seletiva rastreável | protocolo + manifesto apontam fontes e consumidores | contrato/requisito afetado não pode ser omitido | revisão documental independente e links locais |
| Mapa real | caminhos/símbolos e testes existentes | não alegar interfaces internas impostas pelo AST nem funcionalidades futuras implementadas | conferir imports, contratos e inventário local |
| V1/gates intactos | invariantes preservados, CI integral no head final | orçamento/testes dirigidos não dispensam checks; propostas não liberam G4 | diff restrito e revisão independente |
| Métricas | input, cached input como subconjunto, output, evento único | rejeitar soma dupla/cache como input extra e medição inventada | revisão das fórmulas e casos de retry/importação/subagentes |

- Testes: verificação documental de links/caminhos, restrição do diff e whitespace; tentativa dos testes existentes de arquitetura e pipeline. CI integral final continua exigido e não pode ser iniciado sem rede. Não alterar testes nem instalar dependências para contornar restrições.
- Orçamento: média, alvo 60.000 input / 10.000 output; cached input observado como subconjunto. Telemetria de eventos indisponível nesta execução: input/cached input/output desconhecidos, nenhuma economia medida. Checkpoint por marco; se telemetria disponível, 80% exige checkpoint e alvo exige replanejamento conforme protocolo.
- Escalonamento: mudanças fora da lista, conflito contratual material, escopo, arquitetura material, licenças, custos, credenciais, exceções de segurança, ações irreversíveis e bloqueios; apresentar evidência/impacto/opções. Não enfraquecer gates por ambiente offline.
- Revisão independente: solicitada a agente revisor separado nesta execução, somente leitura; achados e resultado registrados após retorno. Não substitui CI nem revisão/aceite do futuro PR.

## Checkpoint e entrega local

HEAD base acima, sem commit novo. Retomar com estado Git, diff e este manifesto; PROGRESS não foi alterado. Patch/hash e logs de validação locais ficam em `artifacts/context-minimum/`; qualquer edição posterior exige renovar evidência. Próxima etapa: concluir revisão independente, registrar checks e bloqueios; depois, sob autorização compatível, criar draft contra feat/pkg-06 e obter checks integrais do SHA final. Não declarar tarefa aceita sem essas evidências.


### Evidência de validação local

- `node --test tests/architecture.test.mjs tests/knowledge-pipeline.test.mjs`: exit 1, dois arquivos falharam ao carregar; zero aprovados e zero skips. `typescript` ausente e `apps/api/dist/knowledge/pipeline.js` ausente. Log completo: `artifacts/context-minimum/tests.log`. Ambiente Node 22.23.4, abaixo do Node 24.22.3 exigido; pnpm e node_modules ausentes. Downloads/instalação não autorizados; falha permanece visível, não foi contornada.
- CI integral e draft PR não executados: sem rede, commits ou pushes por instrução expressa. Base pretendida permanece feat/pkg-06. Aceite final depende dos checks do futuro SHA final e da revisão do PR.
- Primeira revisão independente: sem enfraquecimento identificado; referência incorreta C5/C9 corrigida para C5/C8 conforme contrato financeiro existente. Manifesto preenchido acrescentado após recomendação. Não há benchmark comparável nem alegação de redução medida.

- Validação documental: 13 arquivos Markdown, 81 destinos locais válidos, whitespace e allowlist exata aprovados; caminhos protegidos sem alterações. Comando e resultado em `artifacts/context-minimum/docs-validation.log`.
- Revisão independente final: achados resolvidos, nenhum novo achado nos deltas; revisão documental concluída. CI integral e draft PR pendentes. Resumo em `artifacts/context-minimum/independent-review.txt`.
