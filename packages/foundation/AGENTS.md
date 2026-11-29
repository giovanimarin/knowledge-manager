# Fundação compartilhada

Aplicam-se o [AGENTS raiz](../../AGENTS.md) e o [protocolo de contexto mínimo](../../docs/engineering/minimal-context.md). Estas instruções selecionam contexto; não alteram segurança, contratos, V1 ou gates.

Começar pelo manifesto/delta, trecho do pacote em PROGRESS e [contrato](../../docs/packages/PKG-01-contracts.md) das operações afetadas. Usar o [mapa](../../docs/engineering/module-map.md) para dependências reais e consultar decisão/RF/permissão correspondente antes de editar. Não é obrigatório reler documentos globais não afetados.

Mudanças no entry point afetam API e worker: localizar consumidores. Leases, embeddings e connector-rollout exigem também contratos PKG-02/05/06 afetados. Conferir contexto tenant ausente/cruzado, idempotência e falha de dependências.

Evidências existentes para seleção dirigida: `tests/foundation.test.mjs; tests/telemetry.test.mjs; tests/architecture.test.mjs; scripts/worker-integration.mjs`. Executar positivos e negativos relevantes durante implementação e manter CI integral no head final, sem dispensas. Revisão independente obrigatória; registrar impedimentos e distinguir níveis de evidência. Não editar caminhos fora do manifesto nem modificar o executor Ubuntu por estas instruções.
