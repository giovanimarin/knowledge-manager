# Identidade e composição HTTP

Aplicam-se o [AGENTS raiz](../../../../AGENTS.md) e o [protocolo de contexto mínimo](../../../../docs/engineering/minimal-context.md). Estas instruções selecionam contexto; não alteram segurança, contratos, V1 ou gates.

Começar pelo manifesto/delta, trecho do pacote em PROGRESS e [contrato](../../../../docs/packages/PKG-02-contracts.md) das operações afetadas. Usar o [mapa](../../../../docs/engineering/module-map.md) para dependências reais e consultar decisão/RF/permissão correspondente antes de editar. Não é obrigatório reler documentos globais não afetados.

controller.ts também compõe wiki/editor/ingestão/knowledge: localizar consumidores antes de alterar dispatch. Conferir negação por tenant, sessão revogada, delegação e replay; administração não concede conteúdo.

Evidências existentes para seleção dirigida: `tests/identity-contract.test.mjs; scripts/identity-integration.mjs`. Executar positivos e negativos relevantes durante implementação e manter CI integral no head final, sem dispensas. Revisão independente obrigatória; registrar impedimentos e distinguir níveis de evidência. Não editar caminhos fora do manifesto nem modificar o executor Ubuntu por estas instruções.
