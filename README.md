# KnowledgeManager

Plataforma própria de gestão de conhecimento corporativo: documentos colaborativos, RAG, chat omnichannel e identidade federada.

A versão funcional local está no [PR #33](https://github.com/giovanimarin/knowledge-manager/pull/33). Veja o [acompanhamento](docs/PROGRESS.md) e a [especificação aprovada](docs/packages/PKG-00B.md).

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

## Atualizar a instalação existente

No mesmo checkout da instalação, com os serviços ativos, use o mesmo projeto
Compose, arquivo de ambiente (`.env` por padrão) e configurações locais.
Confira que os arquivos rastreados estão limpos antes de trocar de versão. Se
houver alterações, preserve-as e confira a compatibilidade antes de continuar.

```bash
git status --short
mkdir -p "$HOME/km-backups"
chmod 700 "$HOME/km-backups"
backup="$HOME/km-backups/$(date +%Y%m%d-%H%M%S)"
make backup DIR="$backup"
install -m 600 "${KM_ENV_FILE:-.env}" "$backup.env"
git fetch origin feat/functional-release
git switch --detach FETCH_HEAD
make upgrade DIR="$backup"
make diagnose
```

Execute linha por linha e pare se um comando falhar. Separe uma cópia segura
do arquivo de ambiente original, com permissões `600`, e dos arquivos
referenciados por configurações locais. O arquivo contém `KM_IDENTITY_KEY` e
credenciais do banco. A atualização verifica o manifesto do backup e compara
a chave de identidade com a instalação ativa. Ela recompila imagens, pausa a
aplicação durante a migração e mantém os volumes de PostgreSQL, Redis e objetos.
Após a atualização, entre usando o usuário e o MFA existentes.

## Backup e recuperação

Em **Plataforma**, na seção **Backups**, o operador cria a chave de
recuperação e usa **Fazer backup agora**. O sistema continua em uso. Cada
backup é um arquivo cifrado, relido por inteiro antes de aparecer na lista. A
tela mostra a pasta desta máquina onde ele fica. Guarde a chave e uma cópia do
arquivo fora desta máquina: sem a chave, o backup não abre.

`make backup` faz o mesmo pelo terminal e aparece na mesma lista.
`make backup DIR=<pasta>` é o formato usado antes de `make upgrade`: pausa a
escrita, exporta PostgreSQL e objetos sem cifrar e verifica o manifesto
SHA-256. Guarde essa pasta em armazenamento privado.

Para recuperar, use outro projeto Compose, outra porta e um destino vazio.
Com um arquivo da tela, bastam o arquivo e a chave salva em um arquivo de
texto:

```bash
export COMPOSE_PROJECT_NAME=km-recuperacao
export KM_WEB_PORT=3300
export KM_ENV_FILE=/caminho/privado/recuperacao.env
export KM_AI_DIR=/caminho/privado/recuperacao
make restore FILE=/caminho/privado/copia.kmbackup KEY=/caminho/privado/chave.txt
make diagnose
```

Com uma pasta de `make backup DIR=`, use uma cópia privada do arquivo de
ambiente original:

```bash
export COMPOSE_PROJECT_NAME=km-recuperacao
export KM_WEB_PORT=3300
export KM_ENV_FILE=/caminho/privado/km-backups/instantaneo.env
make restore DIR=/caminho/privado/km-backups/instantaneo
make diagnose
```

O destino precisa estar vazio. A restauração conserva dados e senhas, suspende
todas as empresas e invalida sessões, convites e credenciais de serviço.

### Se a máquina ou o banco se perder

1. Instale o Docker e baixe este repositório na versão do backup ou em uma mais
   nova. Separe o arquivo do backup e a chave de recuperação.
2. Rode o `make restore` acima, em um projeto vazio, e depois `make diagnose`.
3. Informe o operador em `KM_PLATFORM_OPERATORS`, no arquivo de ambiente novo,
   como `empresa/pessoa`, e rode `make start`.
4. Rode `make reactivate ORG=<id da empresa do operador>`. O operador entra com
   a senha e o autenticador que tinha na data do backup.
5. Em **Plataforma**, confira cada empresa e use **Reativar**. As pessoas entram
   de novo e refazem a ligação com os canais.

Pessoas e permissões voltam como estavam na data do backup. Quem saiu depois
dela volta a constar: retire o acesso antes de reativar a empresa ou logo em
seguida. O que foi apagado de vez depois do backup também volta neste caso,
porque o registro da exclusão se perdeu com a máquina.

### Voltar uma única empresa

Em **Plataforma**, abra **Voltar uma empresa para a data de um backup**. A tela
mostra o que será perdido e pede o nome da empresa. Antes da troca, o sistema
guarda uma cópia de segurança, e **Desfazer** volta a ela. As outras empresas
continuam trabalhando. A empresa escolhida fica fora do ar só durante a troca e
volta sozinha ao estado em que estava. As pessoas entram de novo. Quem perdeu
acesso depois do backup continua sem acesso, e o que foi apagado de vez não
volta. Se algo falhar, a empresa fica como estava antes do pedido.

## Respostas escritas pela IA local

A IA vem desligada. Baixe os modelos uma vez, com o Ollama em execução nesta
máquina:

```bash
ollama pull bge-m3
ollama pull qwen3.5:4b
```

Depois, em **Plataforma**, o operador liga e desliga a IA de cada empresa e
escolhe o modelo. A preparação e a avaliação correm em segundo plano, e fechar a
página não as cancela. O modelo só responde se passar na avaliação. Ao trocar, o
modelo anterior continua respondendo até o novo passar. Desligar vale a partir
da próxima pergunta, e nenhum serviço reinicia. Um modelo que a administração
da empresa desativou não volta por esta tela.

Perguntas e documentos não saem da máquina. `make start` deixa pronta uma ponte
que só aceita os modelos autorizados. O padrão é `qwen3.5:4b,qwen2.5:7b`. Para
mudar, defina `KM_AI_MODELS`, separados por vírgula, e execute `make start`.
Reserve 6 GB na placa de vídeo ou espere respostas mais lentas.

Pelo terminal, em emergência, com o mesmo estado da tela:

```bash
make ai-enable ORG=ID_DA_ORGANIZACAO MODEL=qwen3.5:4b
make ai-disable ORG=ID_DA_ORGANIZACAO
make ai-status
```

## Arquivos e fontes conectadas

Em **Conhecimento → Fontes → Adicionar conhecimento** há três caminhos: enviar arquivo, conectar uma fonte ou escrever na Wiki. O arquivo não vira página da Wiki. O Chat cita o original e abre o arquivo ou o endereço dele.

**Antivírus.** `make setup` e `make start` instalam o ClamAV junto. Ele usa cerca de 1,3 GB de memória, não tem rede e recebe assinaturas novas por um serviço separado. Enquanto não estiver pronto, os arquivos aguardam. `KM_SCANNER=off` deixa de instalá-lo, e nenhum arquivo é aceito como disponível.

**Fontes conectadas.** Ficam desligadas até o operador ligar cada conector de cada empresa em **Plataforma**: GitHub, Google Cloud Storage e Google Drive, só leitura. A tela mostra a data da última leitura e o tipo de erro, sem nomes de arquivos. Desligar vale na próxima consulta e na próxima leitura: o conteúdo sai das respostas, mas não é apagado. Ao ligar de novo, ele volta depois que a origem confirma o acesso. Nenhum serviço reinicia.

Pelo terminal, em emergência, com o mesmo estado da tela (sem `CONNECTOR`, vale para os três):

```sh
make sources-enable ORG=ID_DA_ORGANIZACAO CONNECTOR=github
make sources-disable ORG=ID_DA_ORGANIZACAO CONNECTOR=github
make sources-status
```

A única saída para a internet é um serviço com endereços fixos, sempre pronto e usado só por conector ligado. API e worker continuam sem acesso externo. Repositório privado exige uma chave só de leitura, colada na tela e guardada cifrada. Mudanças são conferidas a cada 15 minutos. Se quem conectou sai ou perde a permissão, a leitura para, e o conteúdo sai das respostas depois de 24 horas.

Para as transcrições do Google Meet, conecte a pasta do Drive onde ele as guarda. É preciso ativar a Google Drive API em um projeto do Google Cloud, criar uma conta de serviço sem papéis e compartilhar só essa pasta com o e-mail dela, como leitor.

**Tamanho.** Não há limite de tamanho por arquivo enviado. O navegador manda em partes, e um envio interrompido continua de onde parou em até 24 horas, escolhendo o mesmo arquivo. O preparo acontece em segundo plano: receber, passar pelo antivírus, ler, dividir em trechos e preparar a busca. A tela da fonte mostra cada etapa. O começo de um arquivo grande já responde no Chat enquanto o resto é preparado, com a indicação "Disponível em parte". Quem enviou recebe um aviso quando um preparo demorado termina ou falha.

O que limita é o disco: o produto recusa um envio que não deixe folga para o banco. Uma organização com plano segue o armazenamento contratado.

Limites atuais:

- Na instalação padrão, o acesso dura 10 minutos e se renova sozinho só enquanto há arquivo sendo enviado, por até 24 horas desde a entrada. Se a renovação falhar, entre de novo e escolha o mesmo arquivo para continuar.
- Página digitalizada sem texto não é lida. A tela informa quantas são.
- O preparo da busca usa o processador e faz cerca de 2,6 trechos por segundo. Um livro longo leva horas para terminar.
- Acima de 1,9 GB, o antivírus examina o arquivo em janelas e cada parte de um arquivo do Office em separado. O que ele não consegue examinar fica bloqueado. Em um PDF desse tamanho, uma ameaça em um objeto comprimido com mais de 64 MB, na divisa de duas janelas, pode não ser reconhecida.
- Planilha com mais de 256 MB de textos distintos, ou feita para crescer demais ao abrir, é recusada.
- Arquivo do GitHub vai até 100 MB. Cada fonte conectada lê até 500 arquivos.
- Anexos de páginas da Wiki continuam com os limites da Wiki.

## Histórico, documentos substituídos e conflitos

O texto de cada versão publicada fica guardado pelo prazo de retenção do espaço
(365 dias, se ninguém mudar). Na primeira inicialização depois da atualização,
o worker lê também as versões anteriores. Uma versão retirada, ou que venceu,
encerra o histórico: o que havia antes dela deixa de aparecer.

Em "Histórico", na Wiki ou em um arquivo de fonte, quem pode publicar marca o
documento como substituído ou em conflito com outro. O Chat não responde com
documento substituído, e a pesquisa mostra a situação dele. Marcar ou resolver
um conflito exige poder publicar os dois documentos.

O Chat avisa quando duas fontes discordam e responde a perguntas como "o que
mudou no prazo de reembolso e quando?". O modelo local escolhe quais mudanças
interessam. Os textos e as datas vêm das versões guardadas.

## Perguntas sem resposta

Quando o Chat não encontra a resposta, "Enviar a quem conhece o assunto" manda o texto da pergunta a quem pode editar o espaço, sem o nome de quem perguntou. Em "Conhecimento › Lacunas de conhecimento", a pessoa escreve a resposta, que vira um rascunho da Wiki. O Chat só usa a resposta depois de aprovada e publicada. Perguntas parecidas são reunidas quando a IA local está ligada.

## Modelos locais e diagnóstico

O FR-01C usou Ollama 0.11.10, com CPU e arquivos locais. Reserve 8 GB de RAM
para o ambiente completo e 6 GB livres para os modelos, além do espaço do
Docker, banco, anexos e backup. Os valores são margem de planejamento.
Em um Ollama local acessível apenas por loopback, execute:

```bash
ollama pull bge-m3:latest
ollama pull qwen2.5:1.5b
curl --noproxy '*' -fsS http://127.0.0.1:11434/api/tags | node -e '
const models = JSON.parse(require("node:fs").readFileSync(0, "utf8")).models;
for (const [name, digest] of [
  ["bge-m3:latest", "7907646426070047a77226ac3e684fbbe8410524f7b4a74d02837e43f2146bab"],
  ["qwen2.5:1.5b", "65ec06548149b04c096a120e4a6da9d4017ea809c91734ea5631e89f96ddc57b"],
]) {
  if (models.find(model => model.name === name)?.digest !== digest) {
    throw new Error("Manifesto divergente: " + name);
  }
  console.log(name + " SHA-256 conferido");
}'
```

BGE-M3 fornece vetores de 1024 dimensões sob licença MIT. Qwen2.5 1.5B usa
Apache-2.0 e o blob GGUF do ensaio tem SHA-256
`183715c435899236895da3869489cc30ac241476b4971a20285b1a462818a5b4`.
Se um manifesto divergir, interrompa o uso e valide a nova versão antes de
configurar a instalação. [BGE-M3](https://huggingface.co/BAAI/bge-m3) ·
[Qwen2.5 1.5B](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct) ·
[Prova do FR-01C](https://github.com/giovanimarin/knowledge-manager/actions/runs/46753570877/artifacts/15545162446).

- Execute `make diagnose` para conferir os serviços e a migração aplicada.
- No navegador, entre com MFA, abra uma página e baixe um anexo. No Chat,
  reabra uma conversa e confirme que o histórico permanece acessível.
- Confira embeddings e geração diretamente no Ollama com os comandos abaixo.
  No KM, verifique a pesquisa semântica e uma resposta com citação quando um
  perfil autorizado estiver ativo para o espaço.
- A configuração reproduzível da prova C4/C5 está em `scripts/integration.sh`
  com `KM_FR_REAL_MODEL=1`, para uma instalação descartável. A ativação dos
  adaptadores no ambiente persistente continua sujeita ao gate existente.

```bash
curl --noproxy '*' -fsS http://127.0.0.1:11434/api/embed \
  -H 'Content-Type: application/json' \
  -d '{"model":"bge-m3:latest","input":"Knowledge Manager"}' | node -e '
const { embeddings } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
if (embeddings?.[0]?.length !== 1024) process.exit(1);
console.log("Embedding: 1024 dimensões");
'
curl --noproxy '*' -fsS http://127.0.0.1:11434/api/generate \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen2.5:1.5b","prompt":"Responda somente OK","stream":false,"options":{"num_predict":12}}' | node -e '
const result = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
if (!result.done || !result.response?.trim() || !(result.eval_count > 0)) process.exit(1);
console.log("Geração: " + result.eval_count + " tokens");
'
```

## Inicialização autossuficiente

`make setup`, `make upgrade` e `make start` usam a mesma sequência de dependências, banco, migrações, validação de objetos, serviços e diagnóstico. `make start` cria imagens ausentes e reusa as existentes. Use `make upgrade` para trocar deliberadamente a versão da aplicação preservando uma cópia recuperável. O fluxo conserva as configurações e permissões da instalação.

| Categoria                | Operações                                                                                                                                                                                                                           |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inicialização            | Validação Compose, PostgreSQL, Redis, migrações e checksums, validação dos objetos, contexto local, API, worker e interface.                                                                                                        |
| Rotinas do worker        | Processamento de filas, ingestão e sincronização, notificações e expiração de filas conforme as políticas do pacote.                                                                                                                |
| Interface administrativa | Colaboradores, papéis, concessões, modelos, fontes e canais. Atribuir papéis exige confirmação MFA e autorização de delegação.                                                                                                      |
| Manutenção excepcional   | Backup, recuperação isolada, diagnóstico de falhas, bootstrap inicial do proprietário sem serviço de e-mail, recuperação de acesso pelo operador local quando nenhum usuário pode delegar, retenção forçada e manutenção do editor. |

Instalações antigas podem ter um administrador de identidade sem permissão de edição da Wiki. Abra Administração → Permissões para revisar os papéis e solicitar a concessão a alguém autorizado a delegar. Em instalações sem um delegador habilitado, o operador local deve autorizar explicitamente a recuperação auditada de acesso. A inicialização preserva essa divisão de responsabilidades.

## Sessão de desenvolvimento local

No Compose local publicado em loopback, acrescente ao arquivo de ambiente original (`.env` por padrão) e execute `make start` para aplicar a configuração. Numa atualização de código, siga primeiro o procedimento de backup e upgrade acima.

```dotenv
KM_AUTH_LOCAL_DEVELOPMENT=true
KM_AUTH_MFA_REQUIRED=false
KM_AUTH_SESSION_DAYS=30
```

MFA continua obrigatório pelas regras existentes por padrão e quando `NODE_ENV=production`. A opção local dispensa o desafio no login por senha, inclusive para contas com autenticador cadastrado. O autenticador fica intacto para operações sensíveis, para o login produtivo e para os fluxos federados ou de emergência. Use `http://127.0.0.1:3000` ou `http://localhost:3000` no navegador. Mantenha o endereço escolhido para reutilizar o mesmo cookie.

“Manter conectado” fica marcado por padrão no desenvolvimento local. O prazo absoluto aceita 1 a 30 dias, com padrão de 30. O navegador guarda apenas o cookie de renovação `Secure`, `HttpOnly` e `SameSite=Strict`. O token de acesso fica em memória e a renovação rotaciona os tokens. A opção desmarcada usa cookie de sessão sem persistência explícita. As sessões existentes conservam seus prazos e os autenticadores cadastrados permanecem intactos.
