# Product specification

## O que o produto faz

O Knowledge Manager reúne o conhecimento de uma pessoa, empresa ou outra organização, venha de onde vier, e responde perguntas sobre ele mostrando sempre a fonte.

- **Reunir:** enviar arquivos, conectar repositórios e sites, escrever na wiki ou ler um local de armazenamento (bucket), por exemplo com transcrições de reuniões, vinculado a um espaço da wiki e sem upload.
- **Organizar:** preparar o conteúdo em segundo plano e guardar origem, versão e data.
- **Perguntar:** conversa em linguagem comum, com resposta escrita e a fonte de cada afirmação. Toda resposta pode ser avaliada.
- **Melhorar:** pergunta sem resposta vira lacuna, alguém responde e isso entra na base. As avaliações acompanham a qualidade.
- **Administrar:** o dono da base define quem entra e o que cada pessoa vê.

### Regras fixas

- Afirmação sem fonte não aparece.
- O conhecimento é o centro e a wiki é uma das entradas.
- Ninguém recebe resposta baseada no que não pode ver.
- O histórico é preservado.
- O produto não depende de outra ferramenta.

### Preparado para crescer

Vários clientes isolados entre si e futura mensalidade por uso (armazenamento, perguntas e respostas). O uso por cliente deve ser medido desde já. Mudado pelo proprietário em 29/12/2026: o produto ganha telas de planos e cobrança em modo de teste, com valores fictícios. Cobrança real continua fora.

### O que não é

Chat genérico, gerenciador de tarefas ou gravador de reuniões.

## Especificação

Independent unified corporate knowledge platform, one UI, own domain and authorization. Reference projects: https://github.com/docmost/docmost (content), https://github.com/Mintplex-Labs/anything-llm (RAG), https://github.com/keycloak/keycloak (identity), https://github.com/gambletan/unified-channel (channels). No reference application as runtime dependency.

## Escopo da primeira versão

O workshop aprovou 59 categorias em 60 decisões. A V1 inclui wiki colaborativa e governada, IA configurável e fundamentada, conversa cotidiana por Teams, WhatsApp oficial e Slack, chat web, identidade federada, administração, billing, onboarding/trial, governança, suporte e distribuição. Opera em SaaS compartilhado e instalação dedicada por empresa com o mesmo código e control/data plane separados. Demo isolada e trial de 14 dias, 10 colaboradores, 1 GB e R$20 de crédito comercial sem cartão, configurável. AL-09 (agentes e execução externa) e demais subfuncionalidades futuras constam nos limites.

## Especificação e aceite

Os cinco registros de decisões governam o escopo. A especificação detalha paridade, requisitos, UX, segurança, dados, contratos, validação e plano de PRs. PKG-00 conserva evidências da auditoria; os seus fluxos iniciais são baseline. Implementação aguarda revisão PKG-00B. Testes locais e sandboxes autorizados têm evidências distintas, sem contratação automática.

[PKG-00B](packages/PKG-00B.md) · [Matriz](specification/traceability.md) · [Limites](specification/scope-boundaries.md) · [Roadmap](ROADMAP.md).
