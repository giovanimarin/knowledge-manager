# Manifesto de tarefa — modelo

Copiar apenas para o destino autorizado da tarefa. Preencher antes da edição, atualizar checkpoint e evidências sem copiar especificações inteiras. Campos não aplicáveis exigem justificativa; desconhecidos permanecem explícitos. Este manifesto não altera permissões, orçamento comercial nem gates.

- Identidade: taskId, título, pacote/fronteira, responsável e revisor independente.
- Base: branch de trabalho, base/target do PR, SHA de HEAD, último head validado com link de evidência (ou desconhecido), delta inicial e alterações preexistentes.
- Escopo: resultado observável, V1 preservada, não objetivos e adiamentos aplicáveis, incluindo AL-09.
- Rastreabilidade: decisão/ADR aprovada → RF/RNF/capabilityId → contrato/operação/permissão → fixture/teste positivo e negativo → evidência por commit. Referenciar documento/seção e caminho/símbolo real; não inventar equivalências entre IDs de auditoria e workshop.
- Leituras: fontes normativas e seções afetadas, AGENTS aplicáveis, contrato do pacote, trecho do roadmap/PROGRESS, consumidores encontrados e motivo para ampliar leitura.
- Caminhos permitidos: lista explícita de arquivos/diretórios e tipo de mudança; caminhos vedados e restrições de rede, serviços, custos, credenciais, commits/PRs. Dependência fora da lista exige reavaliar autorização antes de editar.
- Dependências: produtores/consumidores existentes, contratos transversais, migrações e rollback quando aplicáveis, gates locais/sandbox/rollout e limitações conhecidas.

| Operação / decisão / RF | Contrato e permissão | Fixture/teste positivo | Fixture/teste negativo (incluindo isolamento, revogação/replay aplicáveis) | Comando / ambiente | Evidência, resultado e SHA |
| --- | --- | --- | --- | --- | --- |
| preencher com referência real | referência de seção/símbolo | comportamento esperado | negação/erro esperado | dirigido durante edição; integral no head final | saída sanitizada completa e código de saída; pendente até executar |

- Aceite: comportamento e limites verificáveis, invariantes de segurança/isolamento, rastreabilidade completa, critérios do pacote/gates preservados, revisão independente com achados resolvidos e CI integral do head final. Mock, integração local, sandbox e piloto explicitamente separados.
- Plano de testes: comandos existentes dirigidos por operação/consumidores; CI integral final com três checks obrigatórios e demais gates aplicáveis. Não excluir teste que falha nem tratar teste dirigido como substituto de CI.
- Orçamento: complexidade/justificativa, alvos separados input/output, cached input como subconjunto, cobertura/limitações da telemetria e contagem por evento único conforme protocolo. Checkpoint a 80%, por marco sem telemetria e antes de retomada. Ao atingir alvo, replanejar sem reduzir qualidade/escopo.
- Escalonamento: falta/divergência contratual material, expansão de escopo/caminhos não autorizada, produto/arquitetura material, licenciamento, custo, credenciais, exceção de segurança, ação irreversível ou impedimento real. Registrar evidência, impacto e opções, sem segredos.
- Checkpoint/retomada: data, base/HEAD, último head validado, hash do patch e delta, seções lidas, decisões reversíveis, testes e logs, achados, revisão, contagem de eventos/tokens conhecida, pendências e próximo passo. PROGRESS só quando autorizado.
- Entrega: arquivos, evidências locais e links do CI quando disponíveis, limitações/bloqueios, revisor e aceite. PR por fronteira sem merge automático; aprovação exige evidência do SHA revisado.
