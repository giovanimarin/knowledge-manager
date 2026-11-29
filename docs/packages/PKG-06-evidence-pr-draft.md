# Draft — PKG-06: preparar harness RNF-02 e holdout pt/en RNF-06

Base pretendida: `feat/pkg-06`. Continuação da issue #16, tarefa #19. Publicação bloqueada nesta sessão por proibição de rede, commits e push; revisão independente obrigatória antes de aceite.

O smoke existente usa amostra operacional pequena e stub, insuficientes para RNF-02/RNF-06. Este delta acrescenta cliente de benchmark de leitura por socket Unix, percentis/amostras/falhas por operação/filtro/cache e corpus separado com 24 casos pt/en e scorer offline. Os relatórios preservam ausências e mantêm aceite bloqueado. [Contrato, reprodução, métricas e lacunas](PKG-06-evidence.md).

Validação local: sete testes novos aprovados; teste real de transporte local bloqueado por `listen EPERM` (ativo, sem skip). Suíte geral: 16/17 arquivos falharam na primeira rodada por ambiente/dependências/build ausentes e falhas sem diagnóstico interno; reexecução final: 17/17 arquivos falharam, incluindo o teste Unix bloqueado; relatório atualizado no checkpoint. `pnpm verify` indisponível. Sem observações RNF-06: 24 casos ausentes, exit 1. Nenhuma medição de latência da aplicação ou qualidade de modelo nesta sessão. Logs completos em `artifacts/pkg-06-evidence/`, ainda não publicados.

Revisor independente deve validar relevância/ACLs e transições do holdout, redação, denominadores, separação entre evidência sintética e aplicação e adequação do laboratório antes da campanha. Checks obrigatórios do head, inventário da carga-alvo, spans, modelo real e G4 continuam pendentes. PKG-05 conserva 85%, N3.3/N3.4 abertas. V1 e adiamentos preservados.
