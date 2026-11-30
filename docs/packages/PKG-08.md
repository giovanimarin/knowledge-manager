# PKG-08 — Identidade federada e SSO

Base C1/PKG-02 e matriz RF-09, KC-01/02/03/04/06/08. Implementação empilhada sobre PKG-07. Homologação real fica em H1.

| Marco | Tarefas e subtarefas | Aceite verificável |
| --- | --- | --- |
| N1 Protocolos | OIDC Code, PKCE, JWKS e claims. SAML SP-iniciado, assinatura e correlação. | Issuer, audiência, destino, janela, nonce e replay inválidos falham. |
| N2 Identidades | Configuração por tenant, vínculo por prova, JIT e mapeamento de grupos. | E-mail nunca associa conta preexistente. Grupos removidos deixam de conceder acesso. |
| N3 Governança | Administração, teste, rotação, imposição SSO, recuperação de emergência, sessão, logout e revogação. | Configuração sensível exige step-up. Respostas e auditoria redigidas. |
| N4 Gate | Regressão C1 e três checks Foundation. | Isolamento e negativas automatizadas. Ensaios com IdP real em H1. |

C1 inclui `/v1/idp-connections`, `/v1/sso/{connection}/start`, callback OIDC ou ACS SAML e emissão nas famílias de sessão do KM. Provedores previstos incluem Keycloak, Google Workspace, Entra ID, Cognito, IAM Identity Center e OIDC/SAML genéricos.
