# Roadmap funcional

Fila de trabalho definida com o proprietário em 27/12/2026. Trabalhe na primeira fase com itens abertos. Marque um item somente com evidência registrada em `PROGRESS.md`.

## Fase 1: resposta de verdade

- [x] Ativar a IA por configuração explícita do operador, desligada por padrão, só com modelo local.
- [x] Ligar a busca por significado e o modelo local pelo fluxo de instalação, sem montagem manual.
- [x] Resposta em português escrita pela IA, com citação em cada afirmação. Afirmação sem fonte não aparece.
- [x] Recusa quando a evidência não basta, em vez de trechos soltos.
- [x] Tela do chat com a resposta e a fonte lado a lado: documento, versão, data e link para abrir.
- [x] Avaliação disponível em toda resposta, inclusive nas recusas.
- [x] Limite de tempo por resposta adequado ao modelo local.
- [x] Antecipado da fase 4 pelo proprietário, ao fim desta fase: respostas antigas continuam abertas quando o documento ganha versão nova, com o aviso "esta fonte mudou", respeitando revogação.

**Pronto quando:** em 30 perguntas sobre a documentação pública deste repositório, com pelo menos 10 sem resposta nos documentos, 95% das citações são válidas e 90% das perguntas sem resposta são recusadas. O conjunto de perguntas é definido antes de medir e não é ajustado para passar.

**Aceita pelo proprietário em 28/12/2026.**

## Fase 2: conhecimento de qualquer origem

- [x] "Adicionar conhecimento" com três caminhos: enviar arquivo, conectar uma fonte ou escrever na wiki.
- [x] Antivírus incluído na instalação, para liberar Word e PDF.
- [x] Fonte separada de página: arquivo ou repositório indexado direto, sem virar rascunho da wiki.
- [x] Primeiro conector: GitHub, com atualização automática. Decidido pelo proprietário em 28/12/2026: repositórios públicos e privados, só leitura, só na organização dele.
- [x] Leitura de um bucket vinculado a um espaço da wiki, sem upload, começando por transcrições de reuniões. Decidido em 28/12/2026: Google Cloud Storage.
- [x] Estado de cada fonte: processando, disponível ou com erro, e o que fazer.

**Pronto quando:** um PDF, um repositório e uma transcrição em bucket respondem no chat com a fonte original citada, sem ninguém abrir a wiki.

**Aceita pelo proprietário em 28/12/2026**, com dois complementos:

- [x] Fonte de quem saiu ou perdeu a permissão sai das respostas depois de 24 horas sem conferir a origem.
- [x] Leitura de uma pasta do Google Drive, só leitura, para as transcrições do Google Meet. Testada com respostas simuladas; falta a chave do proprietário.

**No radar, sem data:** transcrições do Microsoft Teams, que exigem consentimento do administrador na Microsoft.

## Fase 3: entrada sem ajuda

- [x] Convite por link, com papel escolhido no convite e opção de reenviar.
- [x] Código do autenticador pedido na hora em que for necessário.
- [x] Primeiros passos na página inicial: adicionar conhecimento, perguntar, convidar.
- [x] Botão "Publicar" visível no documento, com aviso enquanto for rascunho.
- [x] Console com tabela, estados em português e erros que dizem o que corrigir.
- [x] Opções técnicas em área avançada.

**Pronto quando:** um usuário novo vai do convite à primeira resposta com fonte sem ajuda, e um colega sem acesso não vê o conteúdo.

**Aceita pelo proprietário em 28/12/2026.**

## Validação do proprietário

O proprietário instala o produto, guarda o conhecimento de um projeto pessoal e conversa com ele. O retorno orienta as fases seguintes. O conteúdo desse projeto nunca entra neste repositório.

Decidido pelo proprietário em 28/12/2026: a fase 4 vem antes desta validação.

## Fase 4: histórico e conflitos

- [x] Mostrar as duas versões da fonte que mudou. O aviso "esta fonte mudou" foi antecipado para a fase 1.
- [x] Conflito mostrado no chat, com as duas fontes e as datas. Em pares de teste separados, 11 de 12 classificados certo; o Chat pode deixar passar algum.
- [x] Conhecimento marcado como vigente, substituído ou em conflito. O substituído sai das respostas e pode voltar.
- [x] Resposta para "o que mudou e quando", com o texto de antes, o de depois e a data.

Evidência na seção "Fase 4" do `PROGRESS.md`. O proprietário autorizou seguir para a fase 5 em 28/12/2026. A validação dele com documentos próprios continua pendente.

## Fase 5: lacunas que viram conhecimento

Parte do PKG-13. Autorizada pelo proprietário em 28/12/2026.

- [x] Agrupar perguntas parecidas sem resposta e encaminhar a quem conhece o assunto. Em pares de teste separados, 19 de 20 certos e nenhuma pergunta diferente reunida.
- [x] Resposta da pessoa vira rascunho, passa por aprovação e entra na base.

Evidência na seção "Fase 5" do `PROGRESS.md`. Aguarda o aceite do proprietário.

## Fase 6: tudo pela interface

Autorizada pelo proprietário em 29/12/2026, antes do aceite das fases 4 e 5, que continuam aguardando o teste dele. Backup, IA, conectores, planos e cobrança em modo de teste passam a ser operados pela tela, sem terminal e sem reiniciar serviços. O escopo e o "pronto quando" de cada item estão na issue.

- [x] Ligar e desligar a IA de uma empresa (#41).
- [x] Liberar os conectores de uma empresa (#42).
- [x] Fazer backup com o sistema em uso (#43).
- [x] Agendar backups e controlar quanto tempo ficam guardados (#44).
- [ ] Conferir um backup e recuperar páginas e arquivos (#45).
- [ ] Voltar uma empresa inteira para a data de um backup (#46).
- [ ] Planos e cobrança em modo de teste (#47).
- [ ] Simular falta de pagamento e bloquear o acesso aos poucos (#48).

**Decisões do proprietário (29/12/2026)**

- O backup fica em uma pasta desta máquina, fora dos volumes do Docker, com cópia cifrada para baixar. Sem nuvem e sem custo.
- A agenda começa desligada. A tela sugere todo dia às 3h, com 7 cópias diárias e 4 semanais.
- Conteúdo apagado de vez não volta pelo backup. O que está na lixeira volta pela lixeira.
- Só o operador da plataforma liga IA e conectores, por empresa.
- Só o administrador da própria empresa recupera páginas e arquivos. O operador não vê o conteúdo.
- A falta de pagamento atinge a empresa inteira, aos poucos: avisos nos dias 1 e 5, IA pausada no 10, somente leitura no 15 e suspensão no 30. Dados nunca são apagados por atraso.
- Os preços são fictícios e identificados como teste.

**Regras para todos os itens**

- A operação não recria, reinicia nem pausa `api`, `worker`, `web`, `db` ou `redis`. No item #46, só a empresa restaurada fica indisponível durante a troca.
- Um teste mantém navegação, chat e envio de arquivo durante a operação. Nada falha por causa dela, e o ID e o `StartedAt` dos contêineres ficam iguais.
- Instalar a fase exige uma última atualização com reinício.
- Nenhum contêiner recebe o socket do Docker, e a API não executa comandos da máquina: ela registra o pedido, e um serviço separado executa.
- `km_app` continua sem `BYPASSRLS`. Mudanças do operador seguem as funções `km.control_*`.
- Ação sensível pede o código do autenticador e fica na auditoria. Falha ao ler uma permissão significa "desligado".
- Operação demorada mostra etapa, andamento, resultado e erro em português. Fechar a página não a cancela.
- Os comandos `make` continuam como emergência e usam o mesmo estado da tela.
- Teste positivo e negativo com duas empresas.

## Sempre

- Isolamento entre clientes e uso medido por cliente: armazenamento, perguntas e respostas. Cobrança real não faz parte deste roadmap. Mudado pelo proprietário em 29/12/2026: as telas de planos e cobrança entram na fase 6, só em modo de teste.
- O que não puder ser testado fica marcado como "não validado".
