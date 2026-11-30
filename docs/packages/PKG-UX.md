# PKG-UX — Acesso e Design System

Base funcional em PKG-08. A [issue #25](https://github.com/giovanimarin/knowledge-manager/issues/25) separa a entrega de acesso da revisão integral. N2 deve fechar antes da homologação V1 e não bloqueia o PKG-09.

## N1 — Acesso e onboarding

| Tarefa | Subtarefas e critério verificável |
| --- | --- |
| Contexto de acesso C1 | Instalação local com uma organização pré-selecionada pelo operador de provisionamento; entrada por link quando há múltiplas organizações. Sem diretório público, busca por e-mail ou descoberta por nome. API C1 continua determinando identidade e autorização. |
| Segundo fator | QR renderizado no navegador, chave manual copiável, aviso de obrigatoriedade, confirmação e códigos de recuperação. Artefatos de teste mascaram QR e chave. |
| Entrada e sessão | Login local e federado, convites e retorno à área de trabalho. Sessão sem MFA obrigatório já configurado permanece no onboarding. |
| Apresentação | Monograma K, marca tipográfica, cores aprovadas, foco, estados de operação e diagnóstico separado em `/diagnostico`. |
| Evidência | Verify, clean smoke, auditoria/SBOM e capturas de desktop, mobile e MFA no artefato de smoke. |

### Contrato de contexto

`GET /access-context` informa apenas se a instalação tem um contexto padrão. O proxy local traduz o contexto `local` no login e no fluxo SSO; o PKG-08 continua validando a sessão e o tenant. Sem configuração padrão, use o link entregue pelo administrador, com o parâmetro `organizacao`. O link é um identificador de roteamento e não concede acesso. Não há lista de organizações. O padrão automático de `make setup` só é calculado quando há exatamente uma organização ativa; a instalação multiempresa pode indicar um padrão específico via variável de processo `KM_ACCESS_DEFAULT_ORG`.

O QR usa a distribuição MIT de [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator), blob `df13f829bf41f36b82f0ed85751ed3b4c39cfeb8`. O arquivo e a licença são servidos pela própria aplicação. A URI permanece em memória no navegador.

## Atualizar localmente com os dados existentes

No mesmo clone e com o mesmo projeto Compose, use um destino novo para o backup.

```sh
make backup DIR="$PWD/backup-antes-pkg-ux"
git fetch origin feat/pkg-ux
git switch --create feat/pkg-ux --track origin/feat/pkg-ux
make setup
make smoke
```

Se a branch local já existir, use `git switch feat/pkg-ux` e `git pull --ff-only`. Preserve o arquivo de ambiente, a chave `KM_IDENTITY_KEY`, o nome do projeto Compose e os volumes. A instalação atualiza imagens e aplica migrações sem remover volumes. Abra o endereço local que já usa e entre com o e-mail e a senha existentes.

## N2 — Revisão de UX V1

| Frente | Subtarefas e critério de aceite |
| --- | --- |
| Fundações | Inventário de padrões, tokens semânticos de cor, espaço, tipografia, elevação e foco; componentes primários com estados em ambos os temas. |
| Estrutura | Layout principal, navegação lateral, hierarquia de sessão e troca de contexto; colapso e teclado em desktop/mobile. |
| Wiki e editor | Espaços, pesquisa, árvore, documento e publicação; preservar colaboração, anexos, permissões e fluxos de revisão. |
| Chat | Histórico e composer, reconexão, streaming, fontes, cancelamento e feedback; manter dependências de autorização do C4. |
| Administração | Separar operações do usuário e de empresa; rever sessões, SSO, papéis, conectores e estados sensíveis. |
| Consistência | Estados vazios, erro, progresso, confirmação e notificações; escopo V1, contraste, teclado, leitor de tela e revisão integrada antes do gate final. |
