// What the person can do about a refusal, in the words of the product.
const byCode: Record<string, string> = {
  step_up_required:
    "Falta confirmar com o código do autenticador. Repita a ação e digite o código.",
  authenticator_required:
    "Esta ação pede o aplicativo autenticador. Ative em “Minha conta” e repita.",
  already_member:
    "Esta pessoa já faz parte da organização. Procure na lista de pessoas.",
  role_not_delegable:
    "Você não pode dar este papel, porque ele permite mais do que o seu. Escolha outro ou peça a quem administra.",
  already_replaced:
    "Um dos documentos já está marcado como substituído. Abra o histórico dele para conferir.",
  another_approver:
    "Este espaço pede a aprovação de outra pessoa, que possa aprovar e publicar.",
  backup_key_missing: "Crie a chave de recuperação antes do primeiro backup.",
  backup_key_different:
    "Esta não é a chave que acabou de ser criada. Confira o que você guardou ou crie outra.",
  backup_gone: "Este backup não está mais guardado. Escolha outra data.",
  private_resource:
    "Este conteúdo recuperado é só de quem o recuperou. Mova o documento para outro espaço antes de compartilhar.",
  restore_refused:
    "Não foi possível começar. Confira o nome da empresa e se já não há outra volta em andamento.",
  ai_paused:
    "As respostas com IA estão pausadas nesta empresa. A busca e a leitura continuam. Fale com quem administra a empresa.",
  read_only:
    "A empresa está em somente leitura. Você pode consultar e exportar. Para o resto, fale com quem administra a empresa.",
  clock_refused:
    "Não há fatura de teste em aberto, ou a empresa não é de teste. Gere uma fatura antes.",
  late_payment:
    "Esta empresa não está suspensa por você. Se for falta de pagamento, simule o pagamento.",
  plan_refused:
    "Não foi possível salvar o plano. Confira se já existe outro com este nome e se o preço começa hoje ou depois.",
  invoice_refused:
    "O período atual já tem fatura. A próxima pode ser gerada quando ele terminar.",
  payment_refused: "Esta fatura já foi paga.",
  recovery_busy:
    "Outro backup está sendo aberto para você. Espere terminar para escolher outra data.",
  backup_schedule:
    "Não foi possível salvar. Crie a chave de recuperação e confira o fuso horário.",
  local_ai_stopped:
    "O Ollama não está respondendo nesta máquina. Inicie o Ollama e tente de novo.",
  local_ai_disconnected:
    "A ligação com o Ollama está parada. Execute “make start” nesta máquina e tente de novo.",
  member_limit:
    "O plano chegou ao limite de pessoas. Suspenda um acesso ou aumente o limite.",
};
const byStatus: Record<number, string> = {
  400: "Algum campo não está no formato esperado. Confira e tente de novo.",
  401: "O acesso não vale mais. Entre de novo e repita.",
  403: "Seu papel não permite esta ação. Peça a quem administra a organização.",
  404: "Este item não existe mais. Atualize a página.",
  409: "Este item mudou ou já existe. Atualize a página e confira.",
  429: "Muitas tentativas. Espere um minuto e tente de novo.",
};

export class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function refusal(response: Response) {
  const { code } = (await response.json().catch(() => ({}))) as {
    code?: string;
  };
  return new Refusal(
    response.status,
    (code && byCode[code]) ||
      byStatus[response.status] ||
      "O serviço está fora do ar por um instante. Tente de novo.",
  );
}
