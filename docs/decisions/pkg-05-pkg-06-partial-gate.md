# Gate parcial PKG-05 → PKG-06

**Decisão de Produto registrada em 28/11/2026.** A implementação empilha PKG-06 sobre `cb5404908b9492244ffd73ffc019a90528580286`. PKG-05 permanece em **85% ponderado, 14/16**, com **N3.3/N3.4 abertas**, PR #14 em rascunho e **G4 pendente**. Cópia administrada segue proposta e desabilitada. [Revisões e decisão de Produto](https://github.com/giovanimarin/knowledge-manager/pull/14).

| Dependência | Admissão no gate parcial | Evidência requerida |
| --- | --- | --- |
| C1 e topologias PKG-02 | Sessão, RLS e autorização atual do ator, inclusive negações | A/B compartilhados e C dedicado; negar antes da recuperação, rerank, contexto de geração e resolução/replay |
| C2 e C3 locais, PKG-03 a PKG-05 | Páginas nativas publicadas e anexos limpos da publicação corrente, geração/modelo ativo | Revogação e retirada eliminam conteúdo, metadados e citações derivadas; reprocessamento mantém revisão rastreável |
| GitHub, GitLab, Bitbucket, Drive, SharePoint, OneDrive, Confluence, Notion, S3, GCS e crawler | Bloqueados em produção. Inventário de objetos, sincronização, credenciais, configuração de conexão e webhooks negados. Ancestrais marcados por objeto ou ACL bloqueiam leitura e indexação | Admitir cada provedor por revisão de código após homologação individual. Cobrir credencial delegada, ACL/negação atual, revisão, revogação, expiração, falha e replay em sandbox autorizado |
| Cópia administrada | Desabilitada | Decisão independente de Produto e Segurança. AL-03 nativo segue exigível |
| C5 modelos | Execução local e fixtures controladas durante implementação | G4 de modelos por provedor autorizado, com política de classificação, logs redigidos, custos e limites explícitos |

A lista produtiva começa vazia. O Compose padrão não encaminha a configuração de fixtures. O smoke habilita os provedores sintéticos exclusivamente em stacks descartáveis, sem credenciais externas. Verificar também o Compose padrão sobre dados previamente ingeridos. A reativação de um provedor exige evidência G4 e revisão da política. Para Notion, S3 e GCS, o G4 ainda precisa do broker e de identidades delegadas em sandboxes autorizados.

Abrir o PR de `feat/pkg-06` inicialmente contra `feat/pkg-05`. Após eventual integração parcial explicitamente autorizada, confirmar o SHA aceito e identificar commits equivalentes, especialmente após squash. Rebasear apenas o delta do PKG-06 sobre a base aceita em revisão, confirmar diff sem duplicação, reexecutar checks sobre o novo SHA e então retargetar. Estratégia e checks exigem revisão explícita antes de integração. A V1 conserva todos os critérios e proteções de main.
