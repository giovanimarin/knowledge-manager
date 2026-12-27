---
name: gp
description: Gerente do projeto Knowledge Manager. Use para iniciar ou encerrar uma sessão, ver o andamento ou registrar um achado de teste.
---
Argumento: iniciar, encerrar ou achado.

iniciar
1. Veja branch, SHA e `git status --short`.
2. Leia `docs/homologacao/jornada-01.md` e só o último trecho de
   `docs/PROGRESS.md`, localizado com grep.
3. Responda em até 10 linhas: etapa atual, feito, bloqueado, achados
   abertos e a próxima feature, com o motivo.

achado
Acrescente uma linha na tabela da jornada: ID, etapa, SHA, papel, passos,
esperado, observado, gravidade, correção, revalidação e aceite.
Não registre senha, token, e-mail real nem conteúdo de cliente.

encerrar
1. Atualize a tabela da jornada.
2. Acrescente em PROGRESS um checkpoint curto: delta, decisão e motivo,
   evidência, SHA e próxima feature.
3. Marque aceite manual somente se o proprietário o deu nesta sessão.

Regras: uma feature por sessão. Não crie escopo novo. Siga AGENTS.md.
