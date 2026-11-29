# PKG-05 — auditoria de implementação e execução interna

A auditoria segue N1–N4 de PROGRESS e AL-03/04/10, RF-04/06, C1/C2/C3. O checklist de implementação é distinto da pontuação histórica de evidências.

| Marco | Subtarefas implementadas | Evidência de código e automação |
| --- | --- | --- |
| N1 · 4/4 | N1.1 recibos/outbox, N1.2 ativação CAS, N1.3 reprocessamento/retry, N1.4 retirada e leitura atual | Worker de ingestão, projeção de publicação, C1/versão, smoke de recuperação e isolamento |
| N2 · 4/4 | N2.1 formatos/ACL, N2.2 segmentos/offsets, N2.3 dedup, N2.4 embeddings e perfis versionados | Extratores e scanner separados, OCR/Office, pgvector, perfis e backfill concorrente, versões e fixtures de perda/negação |
| N3 · 4/4 | N3.1 fontes locais, crawler e REST; N3.2 GitHub/GitLab/Bitbucket; N3.3 Workspace, Graph, Confluence e Notion; N3.4 S3/GCS e provas delegadas | Adaptadores reais, cursores/sinais C3, ACL, retenção/retirada e retry. Agendador com sessão C1 renovada. Broker real por socket com política explícita, STS restrito e tokens delegados atuais. [Matriz](PKG-05-homologation.md) |
| N4 · 4/4 | N4.1 contratos e fixtures, N4.2 integração e A/B/C, N4.3 regressão/CI, N4.4 evidência com proveniência e estado G4 | Testes essenciais e relatórios versionados. [Homologação final](../FINAL-HOMOLOGATION.md) |

São **16/16 subtarefas de implementação**. O smoke autentica componentes KM e usa fixtures para fronteiras externas sem credenciais. No produto, são o provedor real ou o verificador nativo que comprovam o acesso. Ausência, expiração, escopo desconhecido e inconsistência resultam em negação/quarentena. Ação de rollout e G4 permanecem por provedor. Agendamento e delegação fazem parte da implementação; fornecer identidade, escopo e aprovar a custódia são configuração e homologação.

## Broker

Execute `node scripts/ingest-delegation-broker.mjs /run/km-broker/lease.sock /run/secrets/km-delegations.json` sob conta dedicada. Use diretório do socket 0750 com grupo do verificador e arquivo regular 0600, pertencente ao broker, fornecido fora do Git. O arquivo tem `version:1` e `grants`. Cada grant inclui `scope` (todos os campos C3: tenant, fonte, provedor, alvo, objeto, versão, membro, principal, epoch e geração da credencial), `kind` e `expiresAt` em milissegundos. Não copie o manifesto para artefatos. Atualize-o atomicamente sob autoridade autorizada. Remoção, versões alteradas, grants duplicados e replay negam novas emissões.

- **GCS** usa `kind:google-oauth` e `token` OAuth delegado, já emitido para a pessoa aprovada. Um principal externo autorizado deve renová-lo no arquivo antes da expiração. UserInfo e leitura da geração são verificados na origem.
- **Notion** usa `kind:notion-pat` e `token` pessoal autorizado. O prazo de lease local não altera a validade do PAT no provedor. A custódia e a retirada no provedor continuam dependentes da decisão aprovada.
- **S3** usa `kind:aws-role`, `roleArn`, `region` e `externalId` quando a trust o exige. Execute com identidade capaz de assumir apenas os papéis aprovados. O broker chama STS e restringe a sessão ao objeto exato com política inline. O verificador confere conta/ID imutável de papel e VersionId/ETag. A lease KM dura no máximo 60 segundos, separada da validade STS.

Inicie o [verificador](PKG-05-runbook.md#verificador-privado) em processo e socket próprios. A API recebe somente a decisão do verificador. Permissões de rede e diretórios devem restringir cada conta ao respectivo socket. A revisão real de egress, STS, OAuth/PAT e rotação está em H2.

## Runner

Execute `node scripts/ingest-source-runner.mjs /run/secrets/source.json` (ou anexe `--once` para um lote). Use um processo supervisionado por conexão. O arquivo privado contém `version:1`, `intervalMs`, `base` (origem HTTPS do KM ou loopback), `provider`, `target`, `source`, `clientId` e `clientSecret`. Para Git informe `revision`; para REST, `mode` (`document` ou `catalog`). Ative `nativePrivate` apenas com broker e provas configurados. `fullReconcile` solicita reconciliação integral onde aplicável. Runners de S3 precisam da região AWS autorizada no processo. Para crawler/REST com política administrada, os flags já descritos exigem ACL explícita.

O runner renova C1 antes de cada execução, serializa suas tentativas e faz backoff após falha. O cursor e as provas permanecem no C3, permitindo recuperação após reinício. Logs são redigidos; confirme o estado no inventário e nos recibos C3. Eventos seguem como sinais autenticáveis consumidos pela reconciliação. Não usar uma cópia pública da política ou compartilhar a conta do runner com a API.
