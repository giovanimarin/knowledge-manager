# KnowledgeManager

Plataforma própria de gestão de conhecimento corporativo: documentos colaborativos, RAG, chat omnichannel e identidade federada.

Fase atual: [PKG-01 — fundação em validação](docs/PROGRESS.md), conforme a [especificação aprovada](docs/packages/PKG-00B.md). Docmost, AnythingLLM, Keycloak e Unified Channel são referências de engenharia, não aplicações integradas. Segurança multi-tenant, autorização antes da recuperação, testes automatizados e validação de licenças são obrigatórios. Nenhum serviço pago sem aprovação.

## Ambiente local

Com Docker Compose v2, Node 24, Bash, curl e Make, execute `make setup` e abra `http://localhost:3000`. Use `make smoke` para verificar os serviços e `make stop` para pausar o ambiente. [Runbook do PKG-01](docs/packages/PKG-01-runbook.md) · [Acompanhamento e evidências](docs/PROGRESS.md).


Para uma instalação funcional nova, após `make setup` crie a empresa e o
primeiro administrador com os papéis de trabalho:

```bash
bash scripts/local.sh bootstrap "Minha empresa" admin@example.org "Administrador" --workspace
make start
make smoke
```

O bootstrap solicita a senha sem mostrá-la no terminal. Abra
`http://localhost:3000`, entre com o e-mail e configure o MFA. Em uma
empresa existente cujo primeiro administrador ainda não tem acesso à
Wiki, use a operação local auditada com o ID da empresa e o e-mail do
administrador ativo:

```bash
bash scripts/local.sh workspace-grant ID_DA_EMPRESA admin@example.org
```

A criação de espaços exige `content.edit`. A publicação segue a
política de revisão do espaço.
