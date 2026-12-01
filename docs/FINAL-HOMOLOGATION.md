# Backlog central de homologação final

Cada fila conserva os requisitos originais, contratos, gate e dados necessários. A conclusão de desenvolvimento não encerra estas filas. Os relatórios devem incluir SHA, identidade/tenant redigidos, versões, operações, negativas, região/topologia e decisão assinada pelo responsável. Nenhuma admissão automática.

| Fila | Pacotes e requisitos | Evidência final pendente |
| --- | --- | --- |
| H1 Identidade e conhecimento | PKG-01–04, 08, 12 · C1/C2, RF-01–05, RF-12; G2/G3/G4 | Empresa A/B e C dedicado, papéis, MFA, SSO OIDC/SAML, wiki/publicação/revogação, restore e acessibilidade; executar cenários manuais. Ensaiar Keycloak, Google Workspace, Entra ID, Cognito e IAM Identity Center, inclusive rotação, MFA, sessões e desligamento externo. |
| H2 Fontes | PKG-05 · AL-03/04/10, RF-04/06, C3 e G4 | Revisar Sites, REST e GitHub público já exercitados. Ensaios nativos e autenticados restantes para GitHub, GitLab, Bitbucket, Google Drive, SharePoint, OneDrive, Confluence, Notion, S3 e GCS. Validar versões, revogação, rotação, sinais, limites de custo e falhas por provedor. [Matriz e procedimentos](packages/PKG-05-homologation.md) · [Identidades e sandboxes](packages/PKG-05-authenticated-gates.md). |
| H3 RAG e modelos | PKG-06–07 · RF-07, AL-05/06/08/12/14/16, C4/C5, RNF-02/06, G3/G4 | Modelo gratuito com revisão/licença/SHA-256 verificáveis, corpus pt-BR/en e campanha normativa de desempenho. Citações, abstenção, prompt injection, revogação em voo e reuso sob ACL. [Plano do modelo](https://github.com/giovanimarin/knowledge-manager/blob/feat/pkg-06/docs/packages/PKG-06-model-gate.md). |
| H4 Canais e chat | PKG-07, 09–11S · RF-07–11, C4/C6, G3/G4 | Web, WhatsApp oficial, Teams e Slack. Testar desktop e dispositivos móveis, acessibilidade, reabertura de chat, anexos, exportação, compartilhamento e revogação após desconexão. Nos provedores, testar vínculo, consentimento, idempotência, retry, retorno após revogação e destinatários ambíguos. Provedores conforme sandboxes autorizados. |
| H5 Administração, monetização e operação | PKG-12/12B/13/13S/14/15 · RF-12 e requisitos de uso, pagamento, governança e rollout; C7–C10, G4/G5 | Suspensão/retomada, ledger, quotas, estimado/medido, PSP/fiscal, suporte, LGPD, exportação, incidentes e rollback. Homologar custo, isolamento e autorizações do control plane. |
| H6 Testes transversais | V1 · RNF-01/02/06, G1–G5 | Performance e falhas na carga normativa, segurança e revogação multiempresa, SLO com evidência, atualização, backup/restore isolado e cenários manuais com o proprietário. |

## MVP integrado de validação

1. O proprietário cadastra A e B em ambiente compartilhado e C dedicado, cria usuários e papéis distintos e configura consentimentos, orçamento e quota.
2. Em A, cria e publica conteúdo, importa um documento e uma fonte externa autorizada. Edita e remove um item e verifica que publicação, cursor, índice e derivados seguem a revisão correspondente.
3. Com um papel permitido em A, busca semanticamente e pede uma resposta com referências versionadas. Testa ausência de evidência e retirada em voo. B e C repetem as operações e recebem apenas conteúdo autorizado. A não atravessa para outros tenants.
4. Envia a mesma necessidade por chat web e WhatsApp oficial, com identidade vinculada. Testa reenvio idempotente, interrupção e retomada, e negativa segura para identidade ou ACL revogada.
5. No console, confere consumo, cache, quotas e lançamento faturável no ledger. Executa sandbox de cobrança/estorno se autorizado, e confirma visibilidade comercial limitada ao tenant.
6. Restaura um snapshot em stack isolado, repete negativos, executa testes de desempenho e segurança, registra falhas, correções, novo SHA e decisão de liberação.

O MVP é a primeira caminhada ponta a ponta. A validação manual e os ensaios G4/G5 cobrem depois todo o escopo V1, inclusive itens e provedores não usados nessa caminhada. [Escopo da V1](PRODUCT.md) · [Critérios](specification/quality.md).

O PKG-UX deve concluir N2 antes da homologação V1. Em H1, incluir entrada local em instalação atualizada, convite, SSO, autenticação obrigatória e recuperação. Em H4, incluir a navegação e o design revisados em Wiki, editor, chat e administração, com temas claro/escuro, teclado e mobile.

O N2 do PKG-UX inclui a correção e verificação da duplicidade do botão **Gerenciar SSO** reportada pelo proprietário após a validação manual do acesso.

Para PKG-10 em H4, usar aplicativo Meta, WABA e número de teste autorizados, credenciais com permissões de mensageria e gerenciamento e callback HTTPS inscrito no campo `messages`. Validar Graph e download sob egress restrito, vínculo em dois tenants, templates aprovados com consentimento e autorização de custos quando aplicável, OGG/Opus com ffmpeg e modelo local, recuperação e revogação. Manter a ativação bloqueada até o aceite G4.

Para PKG-11 em H4, usar aplicativo Entra de tenant único e Azure Bot com canal Teams, endpoint HTTPS público, manifesto habilitado para anexos quando aplicável e host SharePoint explicitamente aprovado. Validar o perfil comercial do Connector, issuer, audience, serviço e rotação de chaves, vínculo e desinstalação, Group Chat com roster completo, upload e download no cliente, proatividade e recibos sob as políticas reais. Compose conserva isolamento com `scripts/whatsapp-relay.mjs <socket> teams [host-sharepoint]`, `KM_TEAMS_RELAY_DIR` e `KM_TEAMS_RELAY_SOCKET=/km-teams/teams.sock`. Ativar somente após G4.
