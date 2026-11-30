# PKG-08 — Identidade federada e SSO

Base C1/PKG-02 e matriz RF-09, KC-01/02/03/04/06/08. Implementação empilhada sobre PKG-07. Homologação real fica em H1.

| Marco | Tarefas e subtarefas | Aceite verificável |
| --- | --- | --- |
| N1 Protocolos | OIDC Code, PKCE, JWKS e claims. SAML SP-iniciado, assinatura e correlação. | Issuer, audiência, destino, janela, nonce e replay inválidos falham. |
| N2 Identidades | Configuração por tenant, vínculo por prova, JIT e mapeamento de grupos. | E-mail nunca associa conta preexistente. Grupos removidos deixam de conceder acesso. |
| N3 Governança | Administração, teste, rotação, imposição SSO, recuperação de emergência, sessão, logout e revogação. | Configuração sensível exige step-up. Respostas e auditoria redigidas. |
| N4 Gate | Regressão C1 e três checks Foundation. | Isolamento e negativas automatizadas. Ensaios com IdP real em H1. |

C1 inclui `/v1/idp-connections`, `/v1/sso/{connection}/start`, callback OIDC ou ACS SAML e emissão nas famílias de sessão do KM. Provedores previstos incluem Keycloak, Google Workspace, Entra ID, Cognito, IAM Identity Center e OIDC/SAML genéricos.

## Operações e limites C1

| Operação | Contrato |
| --- | --- |
| GET/POST /v1/idp-connections e PATCH/DELETE /v1/idp-connections/{id} | Administrador do tenant. Alterações e operações de segredo exigem step-up. Desativação e rotação revogam famílias e grupos derivados e invalidam callbacks antigos pela revisão. |
| POST /v1/idp-connections/{id}/tests e /activate | Testa JWKS OIDC ou confiança/configuração SAML. A ativação só ocorre após verificação explícita. |
| GET /v1/sso/providers e GET/POST /v1/sso/{id}/start | Tenant explícito. OIDC com Code/PKCE; SAML com requisição correlacionada. POST aceita convite assistido de uso único. |
| GET /v1/sso/{id}/callback, POST /v1/sso/{id}/acs e POST /v1/sso/redeem | Estado e cookie vinculados ao navegador, revisões fixadas e consumo único. Redireciona com handoff de 60 s, que só pode ser resgatado pelo navegador de origem. |
| GET /v1/sso/{id}/metadata | Metadados públicos do SP SAML e certificado público quando configurado. |
| GET/DELETE /v1/external-identities, POST /v1/external-identities/invitations | Histórico do titular, revogação em step-up, vínculo próprio com prova e convite administrativo explícito. Migração usa novo vínculo e revoga o anterior, mantendo o ID interno. Para consolidar um vínculo em conflito, um administrador identifica o vínculo revogado de uma conta suspensa ou encerrada, emite nova prova assistida e o titular comprova o mesmo subject. O histórico continua atribuído às identidades internas originais. |
| GET/PATCH /v1/sso-policy | Imposição por tenant e administrador de emergência ativo com MFA. |
| POST /v1/sso-logout, /v1/sso/{id}/backchannel e /v1/sso/{id}/slo | Revogação local imediata. OIDC logout assinado e SAML LogoutRequest assinado revogam famílias correlacionadas. Refresh revalida vínculo e conexão. |

O plano de homologação exige HTTPS no `KM_SSO_PUBLIC_ORIGIN`, origens fornecidas pelo operador em `KM_SSO_PROVIDER_ORIGINS`, saída restrita a essas origens e envio de cookies seguros ao callback. O Compose padrão mantém saída isolada. Segredos e chave privada são cifrados por tenant e conexão; cadastros e relatórios exibem somente metadados redigidos. Múltiplos certificados do IdP permitem sobreposição durante rotação. OIDC suporta autenticação do cliente via formulário ou HTTP Basic. Grupos incompletos (por exemplo, Entra overage) falham fechado. A evidência local usa asserções descartáveis; compatibilidade de logout e latência de revogação por produto ficam em H1.
