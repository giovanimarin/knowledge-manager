# Ingestão e fontes

Aplicam-se o [AGENTS raiz](../../../../AGENTS.md) e o [protocolo de contexto mínimo](../../../../docs/engineering/minimal-context.md). Estas instruções selecionam contexto; não alteram segurança, contratos, V1 ou gates.

Começar pelo manifesto/delta, trecho do pacote em PROGRESS e [contrato](../../../../docs/packages/PKG-05-contracts.md) das operações afetadas. Usar o [mapa](../../../../docs/engineering/module-map.md) para dependências reais e consultar decisão/RF/permissão correspondente antes de editar. Não é obrigatório reler documentos globais não afetados.

Consultar docs/decisions/pkg-05-pkg-06-partial-gate.md. Posse de credencial não prova leitura privada; conferir ACL atual, quarentena, retirada e replay. G4 pendente e cópia administrada desabilitada permanecem.

Evidências existentes para seleção dirigida: `tests/ingestion.test.mjs; tests/ingestion-private.test.mjs; tests/ingestion-sync.test.mjs; tests/connector-rollout.test.mjs`. Executar positivos e negativos relevantes durante implementação e manter CI integral no head final, sem dispensas. Revisão independente obrigatória; registrar impedimentos e distinguir níveis de evidência. Não editar caminhos fora do manifesto nem modificar o executor Ubuntu por estas instruções.
