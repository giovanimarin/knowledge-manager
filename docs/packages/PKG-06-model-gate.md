# PKG-06 — evidências e aceite de modelos

## Peso gratuito e verificável

1. Segurança e Produto identificam o modelo, revisão imutável, origem upstream, licença SPDX e texto integral aplicável aos pesos e à quantização. Confirmar uso e redistribuição permitidos e custo zero. Conferir também licença do runtime e artefatos auxiliares.
2. Receber arquivo local ou copiar do mirror explicitamente autorizado. Confrontar tamanho e SHA-256 com manifesto ou atestado obtido de fonte independente e confiável vinculada à mesma revisão. Calcular com `sha256sum caminho/do/modelo.gguf` e registrar SHA-256, fonte, data, licença e responsável. Divergência, ausência de prova ou licença ambígua mantém o ensaio bloqueado.
3. Importar em Ollama isolado com Modelfile `FROM /caminho/somente-leitura/modelo.gguf`; fixar runtime, digest do modelo importado, parâmetros, hardware e topologia. Sem egress ou credenciais no prompt. Verificar manifestos novamente após cópia/restore e antes de cada campanha.
4. Rodar corpus versionado e conjunto independente com ACLs representativas. Registrar metadados da execução e resultados redigidos. Um revisor confirma correspondência ao arquivo aprovado antes de classificar a evidência como modelo real.

O registro atual mantém quatro origens explícitas: `no-model`, `cache`, `stub` e `unverified-provider`. Linhas legadas são `legacy`. A classificação de modelo real exige o atestado da campanha. Tokens em stub são contadores sintéticos; hits não representam novas inferências; contadores sem atestado não comprovam identidade do modelo. Aprovação de avaliação em stub vale exclusivamente no modo de fixture.

## Evidências e critérios

| Gate | Aceite e condições |
| --- | --- |
| Qualidade RNF-06 | Recall@10 ≥ 0,85, citações válidas ≥ 95%, abstenção sem evidência ≥ 90% e zero vazamentos. Publicar numeradores/denominadores, precisão de citações relevantes, resultados pt-BR/en, negativos de ACL, critérios de relevância, versão do corpus, falhas e condições de cache. |
| Desempenho RNF-02 | Em 4 vCPU/16 GB, 10 tenants, 100 mil chunks e 20 usuários simultâneos, p95 de API leitura ≤ 300 ms e de recuperação autorizada ≤ 750 ms, excluindo geração. Coletar p50/p95/p99 por etapa, filtros e sem filtros, tamanhos amostrais e resultados com cache frio/quente. Reportar geração separadamente, com tempo até resposta e tokens efetivamente medidos. Os alvos só são avaliáveis nessa configuração. |
| G4 | Revisão formal por capacidade e provedor autorizado. Evidência com versão/escopos, conexão, rotação/revogação, timeout, retry, dados autorizados e callback real onde aplicável. Zero acesso cruzado, no envio ao modelo e nas citações; incidentes, direitos, custo e limitações registrados. Homologação de modelos externos, conectores e rollout depende das aprovações próprias. |

O clean smoke executa `scripts/knowledge-integration.mjs` com o corpus operacional sintético em `contracts/fixtures/knowledge/corpus-v1.json` e guarda `knowledge-baseline.json` (recuperação lexical local). O fixture `scripts/knowledge-revocation-integration.mjs` produz `knowledge-stub.json` (geração simulada e revogação em voo). Esses artefatos cobrem cenários distintos e não demonstram os percentis RNF-02 na carga-alvo ou qualidade com pesos reais.

## Preparação independente da issue #19

[Contrato e roteiro reproduzível](PKG-06-evidence.md) para benchmark RNF-02 e holdout RNF-06 separado dos fixtures operacionais. Os novos relatórios mantêm aceite bloqueado; sete testes de lógica passaram, transporte local bloqueado por EPERM e 24 casos ainda sem observações. Não há medição de aplicação/modelo nesta rodada nem alteração dos alvos e gates acima. Revisão independente obrigatória; modelo real e G4 pendentes.
