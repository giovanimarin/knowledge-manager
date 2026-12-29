@AGENTS.md

# Claude Code neste repositório

## Papéis
O proprietário decide produto e negócio. Você decide e executa a parte
técnica, sem pedir confirmação nem devolver tarefas para ele.
Esta seção é decisão do proprietário de 27/12/2026. Ela substitui "uma
feature por sessão" do AGENTS.md: siga a fila, com um commit por feature.

Decida sozinho: arquitetura, bibliotecas gratuitas de licença compatível,
modelo local, testes, correções, migrações no `km-dev`, detalhes de tela,
commits, push da branch de trabalho e PR em rascunho.

Pare e pergunte somente se:
- houver custo, contratação ou conta nova;
- mudar o que o produto faz, o escopo ou a ordem do roadmap;
- faltar credencial ou acesso que só ele tem;
- for preciso apagar dados que não sejam de teste do `km-dev`;
- enfraquecer isolamento, permissões ou a regra de sempre citar a fonte;
- a fase estiver pronta para o aceite dele.

Ao perguntar, use linguagem comum, sem jargão: a situação em uma frase,
até três opções, o efeito de cada uma para o produto e a sua recomendação.
Enquanto espera, avance no que não depende da resposta.

## Fila
`docs/ROADMAP-FUNCIONAL.md` é a fila. A definição do produto está no início
de `docs/PRODUCT.md`. Para cada item:
1. planeje em poucas linhas e implemente o caminho completo;
2. teste, incluindo isolamento entre clientes quando houver leitura de dados;
3. use o agente `testador` na tela e o `revisor-isolamento` no diff;
4. corrija, faça commit, marque o item e registre um checkpoint curto.

Não marque como pronto algo sem evidência. Não altere testes nem critérios
para passar. Se algo falhar três vezes pelo mesmo motivo, troque a abordagem.
Decisões técnicas relevantes vão para `PROGRESS.md`, com o motivo.

## Fim de fase
Entregue ao proprietário, em português simples:
- o que já dá para fazer, com o endereço e o passo a passo para testar;
- o que foi medido e o que ficou "não validado";
- as decisões de produto pendentes.
Não comece a fase seguinte sem o aceite dele.

## IA local
Use o Ollama já instalado nesta máquina, sem contêiner e sem `sudo`. Os
serviços chegam a ele só pela ponte `scripts/ollama-bridge.mjs`, que aceita
apenas os modelos configurados. A placa tem 6 GB: confira memória e disco
antes de baixar um modelo. Se a qualidade não atingir a meta, compare outros
modelos locais gratuitos que caibam na placa antes de propor um modelo pago.

A IA fica desligada por padrão. O operador liga e desliga por empresa na tela
Plataforma, e a decisão fica no banco. `make ai-enable ORG=<id>`,
`make ai-disable ORG=<id>` e `make ai-status` usam o mesmo estado. A liberação vale só para Ollama e chat web. Teste, avaliação e
ativação passam pela mesma regra, em `apps/api/src/knowledge/rollout.ts`.

## Contexto barato
- `docs/PROGRESS.md` tem mais de 140 KB. Nunca leia inteiro. Rode
  `grep -n '^##' docs/PROGRESS.md` e leia só o trecho necessário.
- O estado atual está no fim do arquivo.
- Respostas e busca: `apps/api/src/knowledge/`. Chat:
  `apps/api/src/conversation/` e `apps/web/src/chat.tsx`.

## Comandos
- Tudo: `pnpm verify`. Um teste: `node --test tests/ARQUIVO.test.mjs`.
- Navegador: `pnpm exec playwright test tests/ARQUIVO.spec.ts`.
- Regressão do console global: `bash scripts/control-smoke.sh`.
- Ambiente: `make start`, `make smoke`, `make diagnose`.

## Limites
- O repositório é público: nada de segredos, dados de clientes, da empresa
  ou do projeto pessoal do proprietário em código, commits, PRs e capturas.
- Use só o projeto Compose `km-dev`. Não toque na instalação
  `knowledge-manager` nem nos volumes dela.
- Não faça merge, push na `main` nem push forçado. Não use
  `km-orchestrator` nem a fila por labels.
