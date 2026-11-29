# PKG-05 — matriz de evidência e homologação

A matriz complementa o [contrato C3](PKG-05-contracts.md) e a [matriz de protocolos](PKG-05-runbook.md#cobertura-por-provedor). Todos os conectores externos permanecem bloqueados no runtime padrão, inclusive as fontes sem provedor registrado (crawler e REST). A sobreposição descartável exige flag, classe e marcador somente leitura. A operação de retirada de acesso continua disponível a quem já tem a permissão exigida. Wiki nativa e uploads preservam seu fluxo C1. A cópia administrada permanece desabilitada.

| Fonte | Ingestão e atualização · implementação/teste | Exclusão, falha e checkpoint · implementação/teste | ACL, revogação e isolamento · implementação/teste | Homologação real |
| --- | --- | --- | --- | --- |
| Sites/crawler | robots, mesma origem, extração e hash; fixture existente | 404/410 e snapshot completo; falha aborta coleta, cursor C3; fixture | Mapeamento explícito, autoria C1, quarentena por padrão; ACL local com A/B/C no smoke comum | Ciclo público controlado comprovado no Actions: 3 páginas por revisão, retirada C1 e A/B/C. Políticas robots adicionais e retirada nativa de acesso seguem pendentes |
| API REST | Recepção C3 e runner anônimo JSON, documento ou catálogo paginado; testes locais | Versão de conteúdo, ciclo/limite/continuação inválida impedem envio, lote C3 com cursor, atualização e tombstone; testes dirigidos e smoke | Mapeamento explícito e política C1; fixture verifica outro tenant e inelegibilidade do item excluído | Ciclo público controlado comprovado: 2 páginas por revisão, retirada C1 e A/B/C. Revogação nativa autenticada segue pendente |
| GitHub | Árvore completa, blobs e SHA; fixtures de visibilidade/identidade nativa | Truncamento, cursor, atualização/exclusão; HMAC, replay e rotação exercitados | Público ou permissão efetiva de cada login/ID; negativas e invalidação via sincronização ou retirada C3 | Ciclo público controlado comprovado com API somente leitura e raw anônimo. Conexão privada, revogação nativa e eventos reais pendentes |
| Google Drive | Files/Changes e ACL explícita; fixture | Delta, reconciliação, mudança de canal e exclusão; fixture | Mapeamento por identidade, negativa na ausência/ambiguidade; fixture | Pendente |
| SharePoint | Graph sites/drive, delta e permissões por item; fixture | Delta, recuperação de token expirado, tombstone e notificação; fixture | Herança/links ambíguos em quarentena; fixture de escopo e revogação | Pendente |
| OneDrive | Graph drive, delta e permissões por item; fixture | Delta, recuperação de token expirado, tombstone e notificação; fixture | Idem, com validação separada de drive e usuário | Pendente |
| Amazon S3 | ListObjectsV2, GET condicional, VersionId/ETag; fixture | Reconciliação, SNS, rotação/replay e exclusões; fixture | HEAD anônimo para público; STS com sujeito e versão para privado; marcadores e revalidação por leitura; fixture | Pendente |
| Google Cloud Storage | Lista, geração e leitura condicional; fixture | Reconciliação, Pub/Sub/OIDC, retry e exclusão; fixture | Prova anônima para público; OAuth delegado vinculado ao principal e geração para privado; fixture | Pendente |
| GitLab / Bitbucket | Inventário paginado, revisão e identidade; fixtures próprias | Falha antes de conciliar exclusões; sinais autenticados e replay; fixtures próprias | Associação efetiva ou mapa por conta/UUID, negativa quando incompleto | Pendentes por produto e tipo de conta |
| Confluence | Polling CQL e versão de página; fixture | Reconciliação completa e exclusões; polling sem webhook habilitado | Permissão efetiva individual e quarentena por ambiguidade; fixture | Pendente |
| Notion | Search, paginação e versão; fixture | Polling e confirmação antes de exclusão; HMAC e replay em fixture | Escopo da integração não prova identidade da pessoa; PAT delegado e revisão por leitura verificados em fixture | Pendente |
| Wiki e uploads locais | Publicação, scan, extração e índice; integração local | Atualização, retirada e recuperação do worker; integração local | Isolamento C1/RLS, publicação e anexos limpos; testes A/B/C | Aceite local histórico, fora de G4 externo |

O smoke comum verifica empresa A/B compartilhada e C dedicada, e C1 antes da leitura de derivados. Isso é evidência transversal e não prova que cada provedor externo execute todas as transições em condições reais.

## Leituras públicas realizadas

- Crawler, `raw.githubusercontent.com/giovanimarin/knowledge-manager/9864958f27aad32182ce564bde359ed624b04510/README.md`. Uma representação, 876 bytes extraídos, SHA-256 `eac385c649c2fa3372d6cf9b459eff8fc91269440a41ee8251f74f611e5420c4`.
- REST, `registry.npmjs.org/fast-safe-stringify/2.1.1`. Uma representação, 3494 bytes normalizados, versão SHA-256 da tupla título/conteúdo `a7693e71740076a617cffef37fde344015eb1164ed47f65c1485e08f361ee53d`.
- `api.github.com` e o site alternativo da IANA devolveram Envoy 403 no CONNECT. Houve acesso real ao conteúdo de site por origem alternativa. As operações REST nativas de GitHub não foram executadas por essa rota.

Repita somente em laboratório autorizado. Execute `crawlSource(url)`, `restSource(url)` ou `gitSource({provider:"github",repository,ref,attestAcl:true})` com Node e valide representação, versão, origem e leitura sem enviar credencial externa. Para REST, `node scripts/ingest-rest.mjs URL ID document|catalog` sincroniza fontes de laboratório. Em modo catálogo o provedor retorna `{revision,items:[{id,title,text}],next}`, fixa a revisão entre páginas e termina com `next:null`. A continuação fica no mesmo endpoint HTTPS. A versão resulta do conteúdo aceito e a comparação autoritativa ocorre apenas após a coleta completa. `KM_REST_SOURCE_ACL=mapped-space` exige a aprovação do operador que administra ACLs do espaço. Sem ela, os itens ficam em quarentena. O runner anônimo não encaminha sessão C1 à origem.

## Procedimento G4 por ambiente

1. Use tenant A/B e instalação C descartáveis, com conteúdo sintético que a organização autorizou publicar. Fixe SHA e versão dos conectores. Registre inventário, identificadores redigidos, escopos, custo zero aprovado e rollback da sandbox. Faça o teste em implantação autorizada; a sobreposição CI continua sendo fixture.
2. Provisione um agente OAuth C1 por tenant e fonte no espaço de ensaio, com governança e administração de ACL estritamente no escopo. Configure a conexão com MFA recente e injete segredos no broker ou sessão temporária, fora do Git, log, histórico de shell e artefatos. Use duas identidades de origem com resultados distintos.
3. Crie item e leia a versão autorizada; sincronize novamente sem mudança. Altere conteúdo e versão, renomeie quando suportado, apague e compare inventário, cursor e tombstone. Autorize A, negue B e C, valide derivados e retire a permissão externa. Prove que a confirmação de exclusão ou revogação afeta a leitura, mesmo se o worker ainda não limpou os derivados. Exercite publicação manual conforme C2.
4. Interrompa um lote, expire o token/cursor ou negue descarga, e reexecute com o último estado válido. Teste rotação e replays com novo e antigo segredo quando houver sinais. Exija que a ACL ambígua falhe fechada. Evidência deve discriminar operação não aplicável, fixture e execução real; submeta a revisão antes de admissão produtiva.

| Integração | Recurso, configuração ou autorização humana |
| --- | --- |
| Sites / REST | Aprovar uma origem pública controlada e descartável, URL/robots e duas representações alteráveis, inclusive remoção. Para REST catálogo, publicar duas páginas da mesma revisão e cenários de resposta incompleta. Autorizar domínio no egress do laboratório, publicação sintética e a política de mapeamento C1. |
| GitHub público / privado | Autorizar egress a `api.github.com`; indicar repositório público controlado e repositório privado de ensaio existentes, com árvore pequena e duas contas de teste. Para o privado, autorizar instalação de GitHub App ou token de curta duração com Contents/Metadata leitura e acesso ao endpoint de permissão efetiva, limitar àquele repositório e fornecer mapa login:ID. Proprietário provisiona webhook push com segredo separado e endpoint de laboratório. |
| GCS | Indicar projeto/bucket existente com orçamento e custo zero explicitamente autorizados, objetos sintéticos versionados por geração, identidade de listagem e OAuth efêmero delegado. Autorizar `storage.objects.list/get` conforme o papel, comprovar `sub` contra o mapa C1 e provisionar Pub/Sub com conta de push, audiência, assinatura e chaves. Configurar negação e rotação do broker. |
| S3 | Indicar conta/bucket existente com versionamento e custo zero explicitamente autorizados. Disponibilizar papel STS de leitura, `s3:ListBucket` no prefixo e `s3:GetObjectVersion` no objeto de ensaio; configurar segunda identidade sem direito. Provisionar tópico SNS e chave/certificado de confiança, e autorizar `kms:Decrypt` somente se o recurso de teste a exigir. |
| Drive | Indicar sandbox Workspace existente, pasta ou shared drive com dois usuários e arquivos publicados para teste; autorizar app OAuth de leitura e consentimento escopado que permita listar arquivos, permissões, Changes e notifications. Configurar callback HTTPS, canal, recurso e token, e revogação do compartilhamento. |
| SharePoint / OneDrive | Indicar tenant Microsoft 365 existente, site/drive e OneDrive de teste separadamente. Administrador autoriza app Graph de leitura no menor escopo que permita enumerar itens, permissões e delta, com recurso selecionado quando aplicável. Configurar subscription, clientState e callback HTTPS; conceder acesso apenas às identidades do ensaio e exercitar retirada em ambos. |
| GitLab / Bitbucket / Confluence / Notion | Indicar contas/workspaces descartáveis existentes, dois principais por sandbox e recursos sintéticos. Autorizar tokens de leitura e endpoints efetivos de permissões; GitLab/Bitbucket/Notion exigem provisionamento de eventos conforme o runbook, Confluence segue polling. Para Notion, autorização explícita do PAT pessoal e da delegação por broker, com identidade e revisão verificáveis. |

Para storage, se não houver confirmação de custo zero por parte do responsável pela conta, o teste permanece pendente. Rotação e revogação precisam de uma identidade de controle que possa alterar a ACL no provedor. Sem esse controle, a leitura pública observada não encerra G4.

## Laboratório público controlado no Actions

A referência `lab/pkg05-public` contém exclusivamente HTML, JSON e Markdown sintéticos. O runner fixa os dois commits de conteúdo (anterior e posterior), sem editar conteúdo durante o ensaio. GitHub REST lista a árvore e lê os blobs anonimamente. O crawler lê HTML por raw.githubusercontent.com e normaliza somente a raiz imutável do laboratório para comparar IDs relativos. O catálogo REST é publicado como JSON no CDN público a partir dos mesmos commits. A continuação tem uma lista explícita de caminhos no mesmo host; por padrão, o adaptador continua limitado ao caminho inicial.

`PKG-05 public homologation` usa runner Linux padrão e `contents: read`. Se o workflow ainda não estiver na branch padrão, aplicar manualmente o label `pkg05-public-homologation` ao PR #14 dispara a mesma rotina, sem merge. O workflow restringe o fallback ao próprio repositório público e a `feat/pkg-05`; o checkout não persiste credenciais. `https.txt` registra conectividade e `results.json` registra operações, versões, hashes e a origem de cada evidência. Resultados do laboratório não habilitam a produção.

A retirada via KM é uma evidência C1 administrada. Os snapshots públicos imutáveis demonstram mudanças de inventário e tombstones na sincronização, sem comprovar mudança nativa de visibilidade, autorização privada, webhook real ou expiração de credencial. O procedimento autenticado anterior define a próxima rodada para GitHub privado, GCS e S3.

Sites e REST concluíram o ciclo público no [run 46311928436](https://github.com/giovanimarin/knowledge-manager/actions/runs/46311928436/artifacts/15330357307). O runner recebeu 403 da API GitHub anônima naquele run. Para repetir somente GitHub, use `connector=github` ou aplique manualmente o label `pkg05-public-github`. Essa modalidade usa o token efêmero e somente leitura na API, confirma visibilidade pública e cruza o hash com uma leitura raw sem credencial. A permissão C1 e a retirada via KM são registradas separadamente da visibilidade pública de origem.

O [ensaio GitHub isolado](https://github.com/giovanimarin/knowledge-manager/actions/runs/46312323919/artifacts/15329549438) passou com dois documentos por revisão. Validou árvore completa, visibilidade pública, igualdade de SHA-256 entre API e raw anônimo, publicação e índice, no-op, atualização, inclusão, tombstone, recuperação após conflito de cursor, checkpoint Git, retirada C1 e A/B/C. O relatório anterior de Sites e REST e este relatório GitHub são evidências complementares de upstream real em implantação descartável. A falha anterior do API anônimo permanece no histórico.

Para a próxima rodada, use o procedimento autenticado acima com um recurso privado por provedor e dois principais. As negativas obrigatórias são perda de acesso à origem com a credencial de execução ainda válida (GitHub), rejeição de geração sob principal delegado (GCS) e rejeição de VersionId/ETag sob identidade STS distinta (S3). Exercite rotação e confirmação de eventos reais no laboratório, incluindo replays. Nenhuma dessas capacidades foi homologada pelo ensaio público.

## Pontuação granular por operação

Os códigos e pesos estão no [padrão de acompanhamento](connector-progress.md). Uma letra indica crédito comprovado. Um travessão indica operação sem crédito. A coluna de laboratório distingue acesso externo real de fixture. `A` em F não é uma operação válida: a ACL da origem pertence a S. Retirada administrada pelo KM dá crédito à fronteira local de isolamento (I), sem crédito à revogação nativa (N). Rotação sem evento real ou evento sem rotação não atende E.

| Grupo / conector | I 25 | T 20 | F 25 | S 20 | G 10 | Total | Evidência e limite |
| --- | --- | --- | --- | --- | --- | ---: | --- |
| N3.1 Sites | LUCA | LUCA | LUCR | I | — | 75% | [Origem e ciclo público](https://github.com/giovanimarin/knowledge-manager/actions/runs/46311928436/artifacts/15330357307); sem mecanismo de webhook/credencial na fonte anônima. ACL nativa fora do KM em aberto |
| N3.1 REST | LUCA | LUCA | LUCR | I | — | 75% | Mesmo artefato, catálogo público. Sem webhook/rotação em modo anônimo; não extrapolar ao modo autenticado |
| N3.1 Wiki/uploads | LUCA | LUCA | LUCR | AI | — | 80% | Regressão C1/C3 com publicação real no KM, sem provedor externo para G4, revogação externa ou webhook |
| N3.2 GitHub | LUCA | LUCA | LUCR | I | — | 75% | [Árvore real, API/raw e checkpoint](https://github.com/giovanimarin/knowledge-manager/actions/runs/46312323919/artifacts/15329549438); permissão e eventos privados pendentes |
| N3.2 GitLab | LUCA | LUCA | — | — | — | 45% | Fixture de identidade, inventário/retry e replay; nenhum G4 real |
| N3.2 Bitbucket | LUCA | LUCA | — | — | — | 45% | Fixture de UUID/ACL, inventário/retry e replay; nenhum G4 real |
| N3.3.1 Drive | LUCA | LUCA | — | — | — | 45% | Fixture com Changes, ACL explícita e canal de notificação |
| N3.3.2 SharePoint | LUCA | LUCA | — | — | — | 45% | Fixture Graph delta, ACL explícita e subscription; ensaio no site pendente |
| N3.3.3 OneDrive | LUCA | LUCA | — | — | — | 45% | Mesmo protocolo Graph com fixture de drive; ensaio OneDrive próprio pendente |
| N3.3.4 Confluence | LUCA | LUCA | — | — | — | 45% | Fixture de CQL/permissão efetiva; webhook fora do adaptador, polling é o mecanismo aplicável, sem crédito automático |
| N3.3.5 Notion | LUC | LUCA | — | — | — | 38,75% | Prova PAT por pessoa existe e tem fixture; crédito I-A retido até vincular broker e identidade verificáveis no workspace |
| N3.4.1 GCS | LUC | LUCA | — | — | — | 38,75% | Geração, Pub/Sub e negações em fixture; falta delegação verificada para fechar I-A |
| N3.4.2 S3 | LUC | LUCA | — | — | — | 38,75% | VersionId/ETag, SNS e negativas STS em fixture; falta delegação verificada para fechar I-A |

As evidências automatizadas e as fronteiras de prova estão no [clean smoke da linha de base](https://github.com/giovanimarin/knowledge-manager/actions/runs/46312651347) e no [runbook por provedor](PKG-05-runbook.md#cobertura-por-provedor). Nenhum conector desta revisão ganha admissão produtiva. Wiki/uploads conservam o aceite nativo anterior.

**Reconciliação de pesos.** N1 30, N2 30, N3 30, N4 10. N3.1/N3.2 conservam seus 15 pontos históricos e são detalhados acima para transparência, sem dupla contagem. As duas subtarefas abertas dividem os 15 pontos restantes em 7,5 pontos cada. N3.3 divide 7,5 por cinco (1,5 por conector); N3.4 divide 7,5 por dois (3,75 por conector). N3.3 = 3,28125; N3.4 = 2,90625. Progresso granular = 85 + 3,28125 + 2,90625 = **91,1875%**. A linha de base de aceite integral continua **85% e 14/16**. A diferença de 6,1875 p.p. é crédito parcial de engenharia e testes das subtarefas abertas, sem aceite G4 ou prontidão produtiva.

Dos 15 pontos reavaliados, **3,1875** são implementação, **3,0000** são testes automatizados e **0** é homologação real nas subtarefas N3.3/N3.4. Isso separa engenharia, ensaios e liberação. A prontidão produtiva externa continua bloqueada.

## Laboratório autenticado reproduzível

A [auditoria](PKG-05-authenticated-gates.md) distingue lacunas de implementação, evidência de fixture, ensaio real e insumos humanos. Ela inclui o workflow privado e o comando de prova de storage, com os limites explícitos de ambos.
