# Wiki e anexos

Aplicam-se o [AGENTS raiz](../../../../AGENTS.md) e o [protocolo de contexto mínimo](../../../../docs/engineering/minimal-context.md). Estas instruções selecionam contexto; não alteram segurança, contratos, V1 ou gates.

Começar pelo manifesto/delta, trecho do pacote em PROGRESS e [contrato](../../../../docs/packages/PKG-03-contracts.md) das operações afetadas. Usar o [mapa](../../../../docs/engineering/module-map.md) para dependências reais e consultar decisão/RF/permissão correspondente antes de editar. Não é obrigatório reler documentos globais não afetados.

Conferir árvore/ACL nos dois lados de movimentos, scan antes de bytes, versões, exportação e tenant negado. Wiki usa EditorStore e identidade: ampliar leitura quando afetados.

Evidências existentes para seleção dirigida: `tests/wiki-contract.test.mjs; tests/wiki-attachments.test.mjs; tests/wiki-conversions.test.mjs; scripts/wiki-integration.mjs; tests/wiki.spec.ts`. Executar positivos e negativos relevantes durante implementação e manter CI integral no head final, sem dispensas. Revisão independente obrigatória; registrar impedimentos e distinguir níveis de evidência. Não editar caminhos fora do manifesto nem modificar o executor Ubuntu por estas instruções.
