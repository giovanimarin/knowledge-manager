# Acompanhamento de capacidades por conector

Para os próximos pacotes, congele os pesos originais do pacote e dos marcos antes de aplicar esta regra. Divida cada subtarefa coletiva entre os conectores que ela já abrange, com pesos iguais quando o plano aprovado não discriminar pesos. Publique as operações antes da medição. Não multiplique crédito por reutilizar um mesmo teste em um novo conector.

| Critério | Peso | Operações mínimas (peso igual dentro do critério) |
| --- | ---: | --- |
| I · implementação | 25% | Ler/extrair a representação (L); atualizar e deduplicar (U); exclusão, cursor e reconciliação (C); aplicar identidade/ACL na origem e política de falha fechada (A) |
| T · testes automatizados | 20% | Leitura/extrator (L); atualização e retomada (U); exclusão e cursores (C); negativas ACL/isolamento (A) |
| F · homologação funcional real | 25% | Ler e ingerir origem real (L); atualização/no-op (U); exclusão e inventário completo (C); retomada com checkpoint (R) |
| S · segurança e permissões reais | 20% | Leitura permitida e negada (A); isolamento/derivados (I); retirada nativa e reavaliação (N); rotação real e autenticidade de evento quando aplicável (E) |
| G · aceite G4 | 10% | Evidência integral revisada e decisão explícita (G) |

Cada operação só recebe crédito com evidência identificável do cenário e do SHA. Resultado parcial é contabilizado pelas operações concluídas, sem completar critérios por aproximação. Uma operação não aplicável permanece sem crédito automático e com justificativa registrada. Uma equivalência exige operação substituta e revisão explícita de mesmo rigor. Aceite é binário e independente da pontuação. A coluna de prontidão é bloqueada enquanto faltar aceite ou condição de rollout. Preserve resultados históricos, anexe a diferença do método e publique separadamente engenharia, homologação e prontidão.
