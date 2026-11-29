# Recuperação, modelos e avaliação

Aplicam-se o [AGENTS raiz](../../../../AGENTS.md) e o [protocolo de contexto mínimo](../../../../docs/engineering/minimal-context.md). Estas instruções selecionam contexto; não alteram segurança, contratos, V1 ou gates.

Começar pelo manifesto/delta, trecho do pacote em PROGRESS e [contrato](../../../../docs/packages/PKG-06.md) das operações afetadas. Usar o [mapa](../../../../docs/engineering/module-map.md) para dependências reais e consultar decisão/RF/permissão correspondente antes de editar. Não é obrigatório reler documentos globais não afetados.

Consultar docs/packages/PKG-06-model-gate.md e gate parcial quando afetados. Conferir ACL antes de retrieval/rerank/cache/contexto/saída, citações revogadas e A/B/C. Separar stub, modelo real e G4; metering de produto não é métrica de engenharia.

Evidências existentes para seleção dirigida: `tests/knowledge-pipeline.test.mjs; scripts/knowledge-integration.mjs; scripts/knowledge-revocation-integration.mjs`. Executar positivos e negativos relevantes durante implementação e manter CI integral no head final, sem dispensas. Revisão independente obrigatória; registrar impedimentos e distinguir níveis de evidência. Não editar caminhos fora do manifesto nem modificar o executor Ubuntu por estas instruções.
