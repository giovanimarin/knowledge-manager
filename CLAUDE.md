@AGENTS.md

# Claude Code neste repositório

## Prioridade atual
Primeira jornada manual: operador global → cadastro da empresa cliente →
convite do titular → onboarding → login/MFA → usuários → logout.
Não avance de etapa sem aceite explícito do proprietário.
Pacotes em stand-by: 11S, 12 comercial, 12B, 13, 13S, 14 e 15.

## Contexto barato
- `docs/PROGRESS.md` tem mais de 140 KB. Nunca leia inteiro. Rode
  `grep -n '^##' docs/PROGRESS.md` e leia só o trecho necessário.
- O estado atual começa em "FR-01 — Candidato funcional". O topo do
  arquivo é histórico e não reflete os PRs empilhados.
- Console global: `apps/api/src/control/` e `apps/web/src/administration.tsx`.
- Identidade: `apps/api/src/identity/` e `apps/web/src/identity.tsx`.

## Comandos
- Tudo: `pnpm verify`. Um teste: `node --test tests/ARQUIVO.test.mjs`.
- Navegador: `pnpm exec playwright test tests/ARQUIVO.spec.ts`.
- Regressão do console global: `bash scripts/control-smoke.sh`.
- Ambiente: `make start`, `make smoke`, `make diagnose`.

## Limites
- O repositório é público: nada de segredos, dados de clientes ou da
  empresa em código, commits, issues, PRs e capturas.
- Use só o projeto Compose `km-dev`. Não toque na instalação
  `knowledge-manager` nem nos volumes dela.
- Não faça merge. Não use `km-orchestrator` nem a fila por labels.
