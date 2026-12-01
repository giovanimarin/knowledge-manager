# Execução de desenvolvimento e homologação

A sequência prioriza implementar a V1 completa e manter as interfaces e políticas estáveis. A falta de uma credencial, sandbox ou sessão manual externa não bloqueia o desenvolvimento do próximo pacote se os contratos necessários estiverem implementados, os checks essenciais tiverem passado e a dependência externa estiver no [backlog final](../FINAL-HOMOLOGATION.md). Falta de adaptador, autorização, integridade ou implementação real continua pendência de engenharia.

Cada pacote registra cinco indicadores independentes no PROGRESS, com denominador explícito e SHA/ambiente da evidência:

| Indicador | Regra |
| --- | --- |
| Implementação | Operações funcionais do contrato, inclusive caminhos de erro e dependências internas, em código executável. Test doubles só nas fronteiras de teste. |
| Automação essencial | Build, lint, format, tipos, contratos, migrações, integridade, segurança, isolamento e regressões críticas aplicáveis. Preservar checks obrigatórios e registrar a execução no SHA. |
| Homologação funcional | Operações manuais ou de sandbox real aprovadas no ambiente indicado, por provedor e capacidade. |
| Segurança real | Identidades, escopos, revogação, rotação, replays, derivações e isolamento em integração real. Fixtures não conferem crédito. |
| Prontidão produtiva | Decisão por capacidade depois de cumprir gates, homologações aplicáveis, segurança, desempenho e revisão de rollout. |

Concluído para desenvolvimento exige implementação integral e automação essencial verde. Homologações funcional e de segurança, G4 e prontidão continuam independentes. Para conectores, use a [decomposição por operação](../packages/connector-progress.md) como histórico comparável e registre o progresso de cada eixo à parte. Mantenha histórico, pesos e critérios normativos. Condições de aceite e de produção em [qualidade](quality.md) continuam vinculantes.

Na etapa final, use o MVP integrado como primeira rodada de validação e corrija os achados com regressões focadas. Revise toda a V1, incluindo operações e provedores fora do caminho principal do MVP. Não copie dados reais para teste e não exponha credenciais em PRs, logs ou relatórios.

## Unidade de entrega vertical (#29)

Uma sessão implementa uma feature pequena, com contrato delimitado, dependências explícitas e resultado observável de ponta a ponta. Antes de editar, identificar apenas os arquivos necessários e o critério de aceite. Validar a jornada real pela interface ou API aplicável, incluindo persistência, retorno e segurança crítica; fixtures externas não substituem implementação. Manter os cinco indicadores por pacote e registrar features separadamente, sem alterar denominadores históricos. Checks locais focados por incremento, checks abrangentes no fechamento e CI obrigatório preservado. Limite de execução gera checkpoint, não conclusão. Retomar em sessão nova pelo delta. Evitar refatoração global e duplicação de contratos. Fila inicial e regressões funcionais na [issue #29](https://github.com/giovanimarin/knowledge-manager/issues/29).
