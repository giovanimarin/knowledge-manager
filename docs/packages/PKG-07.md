# PKG-07 — Chat Web

Base funcional em PKG-06 e autorização C1. C4 e AL-07 governam o chat web. A homologação de modelos e conectores continua na fila H3/H4.

| Marco | Tarefa e subtarefas | Aceite verificável |
| --- | --- | --- |
| N1 Conversas | Criar, listar, pesquisar, renomear, favoritar, arquivar e excluir. Criar, cancelar e ramificar turnos. | Sessão obrigatória, histórico privado, sem acesso cruzado. Turno criado com chave de idempotência, ramo preserva original. |
| N2 Respostas | Integrar C4/C5, persistir estado, entregar eventos com sequência e retomar após desconexão. | Repetir Last-Event-ID sem duplicar saída. Revogar sessão, ACL ou origem durante geração e replay retira conteúdo e citações. |
| N3 Uso e distribuição | Interface responsiva, retry, citações, anexos, compartilhamento, exportação e feedback. | Desktop/mobile com teclado. Compartilhamento e exportação reautorizam cada fonte por destinatário; anexos passam por validação, scan e vínculo privado. |
| N4 Gate | Regressão essencial, integração C4, segurança e backlog final. | Verificar migração, restauração, isolamento, corrida de cancelamento e os três checks Foundation. Homologação externa permanece separada. |

| Operação C4 | Entrada e efeito |
| --- | --- |
| GET/POST /v1/conversations; GET/PATCH/DELETE /v1/conversations/{id} | Sessão de pessoa. Criação privada, edição e retirada pelo titular. Listagem permite pesquisa e filtros; o histórico aceita cursor `before`. |
| POST /v1/conversations/{id}/turns | Mensagem, escopo, modo, resposta corporativa ou geral, revisão elegível, anexos, ramo e chave de idempotência. 202 com identificador e situação. |
| GET /v1/knowledge/model-options | Lista revisões elegíveis pelo C5 e pelo escopo do chat, com os bloqueios G4 ativos. |
| GET /v1/turns/{id}/events | SSE autenticado, sequência estável, retomada Last-Event-ID. Revalidar dependências antes da emissão e do replay. |
| DELETE /v1/turns/{id}/generation | Cancelamento idempotente. Estado terminal impede promover resposta atrasada. |
| POST /v1/conversations/{id}/shares; DELETE /v1/shares/{id} | Destinatário identificado no tenant, com visibilidade condicionada à política e às fontes. |
| POST /v1/conversations/{id}/exports; GET /v1/conversation-exports/{id} | Exportação assíncrona e autorizada, com preservação de versão e bloqueio após revogação. |
| POST /v1/conversations/{id}/attachments | Até três anexos por turno, 48 KB cada. TXT, Markdown, CSV, PDF textual e DOCX; scan obrigatório, extração local e vigência de 24 horas. |
| POST /v1/turns/{id}/draft-proposals | Prévia com evidência reautorizada. Confirmação cria rascunho restrito sob a fonte única, com permissão de edição na Wiki. |
| POST /v1/turns/{id}/feedback | Feedback privado do titular. |

A UI usa o C4 existente para resolver cada citação e renderiza respostas como texto. Revisões de conversa, respostas e anexos seguem retenção e política de publicação aplicáveis.

Os fragmentos SSE derivam do resultado persistido pelo C4. A aplicação não envia tokens brutos do provedor. A exportação é processada em segundo plano com lease; o artefato cifrado vence em uma hora e cada download revalida fontes e classificação.
