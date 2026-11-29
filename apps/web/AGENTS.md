# Consumidores web

Aplicam-se o [AGENTS raiz](../../AGENTS.md) e o [protocolo de contexto mínimo](../../docs/engineering/minimal-context.md). Estas instruções selecionam contexto; não alteram segurança, contratos, V1 ou gates.

Começar pelo manifesto/delta, trecho do pacote em PROGRESS e [contrato](../../docs/specification/interfaces.md) das operações afetadas. Usar o [mapa](../../docs/engineering/module-map.md) para dependências reais e consultar decisão/RF/permissão correspondente antes de editar. Não é obrigatório reler documentos globais não afetados.

Selecionar contratos C1/C2/C3 dos pacotes 02–04 por operação HTTP/WS. UI não concede autorização; conferir fluxo positivo, negação/revogação e ausência de metadados privados. Não criar contratos paralelos no cliente.

Evidências existentes para seleção dirigida: `tests/readiness.spec.ts; tests/wiki.spec.ts; tests/editor.spec.ts`. Executar positivos e negativos relevantes durante implementação e manter CI integral no head final, sem dispensas. Revisão independente obrigatória; registrar impedimentos e distinguir níveis de evidência. Não editar caminhos fora do manifesto nem modificar o executor Ubuntu por estas instruções.
