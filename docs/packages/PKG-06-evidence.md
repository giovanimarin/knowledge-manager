# PKG-06 — coleta de evidências

Os comandos usam dependências Node já presentes. Nenhum faz download ou declara aceite. Os relatórios registram a origem e denominadores, sem sessões, consultas, respostas ou texto do corpus. [Gate e critérios normativos](PKG-06-model-gate.md).

## RNF-02

Em laboratório local, exponha a API existente por um socket Unix privado com um relay de loopback. Por exemplo, quando `socat` já estiver disponível, use `socat UNIX-LISTEN:/tmp/km-api.sock,mode=0600,fork TCP:127.0.0.1:3000` em um diretório exclusivo. Mantenha o relay restrito à API local.

Prepare uma configuração privada em modo 0600 com `concurrency` (1–20), `rounds` e `workloads`. Cada workload contém `id`, `stage` (`api-read` ou `retrieval`), `path` (`GET /v1/wiki/pages/{id}` ou `GET /v1/search?q=...`), `filters` (`filtered` ou `unfiltered`), `cache` (`cold`, `warm` ou `unknown`) e um token C1 por slot em `tokens`. Execute:

```sh
node scripts/knowledge-evidence/benchmark.mjs /tmp/km-load.json /tmp/km-api.sock /tmp/km-rnf02.json
```

Use a configuração normativa de 4 vCPU/16 GB, 10 tenants, 100 mil chunks indexados e 20 identidades concorrentes. Verifique inventário, escopos, corpus, hardware e estado de cache de forma independente. Faça e registre o reset/aquecimento antes das amostras aplicáveis. O cliente mede HTTP até a leitura integral, em batches fechados; reporta status, falhas, p50/p95/p99 e n. A campanha-alvo, spans internos e geração real exigem evidências próprias.

## RNF-06

O holdout independente contém 20 documentos sintéticos e 24 casos pt-BR/en, separados do smoke e dos dados de ativação. Revise relevância, ACLs e representatividade antes da campanha. Publique os textos no fluxo nativo e prepare os estados previstos por caso (publicação, retirada, acesso negado e revogação). Use identidades separadas ou faça campanhas isoladas para estados incompatíveis. Guarde em manifesto privado `pages` (UUID de página → `{documentId,publicationId}`) e `cases` (ID de caso → `{token,scope?}`). Para páginas retiradas, vincule a publicação anterior para detectar retorno indevido. IDs internos ficam fora do relatório.

```sh
node scripts/knowledge-evidence/observe.mjs contracts/fixtures/knowledge/independent-v1.json /tmp/km-holdout.json /tmp/km-api.sock /tmp/km-rnf06.json
```

A coleta consulta busca e resposta e resolve cada citação com a mesma identidade, sem seguir URLs devolvidas pela API. Emite recall documental no top 10, validade e precisão de citações, abstenção e canários de vazamento, por idioma. A origem `local-api-unattested` exige verificação independente antes de atribuição a modelo real. O avaliador também admite observações capturadas em campanhas separadas pelo CLI `evaluate.mjs`. Observações ausentes ficam explícitas.

## Integridade offline de pesos

O manifesto independente deve conter `format: "gguf"`, `model`, `revision`, `licenseSpdx`, `attestation` (referência independente) e os objetos `weights` e `license`, cada qual com `bytes` e `sha256` minúsculo. Vincule ambos à mesma revisão e à licença da quantização. O comando lê arquivos regulares por descritor, rejeita links simbólicos e divergências, e grava o recibo em um caminho novo:

```sh
node scripts/knowledge-evidence/verify-weights.mjs manifesto.json modelo.gguf LICENSE recibo.json
```

O recibo comprova correspondência com a declaração fornecida. Aprovação exige autenticidade da declaração, revisão da licença, verificação do digest do modelo importado e execução da campanha. Não foi disponibilizado peso com esses elementos em arquivo local ou mirror autorizado.
