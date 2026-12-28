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

## Sempre

- Isolamento entre clientes e uso medido por cliente: armazenamento, perguntas e respostas. A cobrança não faz parte deste roadmap.
- O que não puder ser testado fica marcado como "não validado".
