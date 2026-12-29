import { useEffect, useState } from "react";
import { day } from "./billing-parts";

type Request = <T>(path: string) => Promise<T>;
export type Standing = {
  stage: string;
  solves?: boolean;
  next?: string | null;
  next_on?: string | null;
};
export const stageNames: Record<string, string> = {
  none: "Em dia",
  notice: "Primeiro aviso",
  second_notice: "Segundo aviso",
  ai_paused: "IA pausada",
  read_only: "Somente leitura",
  suspended: "Suspensa",
};
const effects: Record<string, string> = {
  ai_paused:
    "As respostas com IA estão pausadas. A leitura e a busca continuam.",
  read_only:
    "A empresa está em somente leitura. Você pode consultar e exportar. Nada foi apagado.",
};
const coming: Record<string, string> = {
  second_notice: "vem o segundo aviso",
  ai_paused: "as respostas com IA param",
  read_only: "a empresa passa a somente leitura",
  suspended: "a empresa é suspensa e todos saem",
};

// What stopped, for everyone. The date and the way out, for who can solve it.
export function StandingNotice({
  request,
  place,
}: {
  request: Request;
  // Read again at each change of area.
  place: string;
}) {
  const [standing, setStanding] = useState<Standing>();
  useEffect(() => {
    let current = true;
    const read = () =>
      void request<Standing>("/organization/standing").then(
        (result) => current && setStanding(result),
        () => {},
      );
    read();
    const timer = setInterval(read, 60000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [request, place]);
  if (!standing || standing.stage === "none") return null;
  return (
    <section className="km-standing" aria-label="Situação da empresa">
      <strong>
        {standing.solves
          ? `Falta de pagamento (teste): ${stageNames[standing.stage]?.toLowerCase()}.`
          : stageNames[standing.stage] + "."}
      </strong>{" "}
      {effects[standing.stage]}{" "}
      {standing.solves ? (
        <>
          {standing.next &&
            standing.next_on &&
            `Em ${day(standing.next_on)}, ${coming[standing.next]}. `}
          Para resolver, a fatura em aberto precisa ser paga. Quem cuida das
          finanças a encontra em Administração, “Plano e faturas”. Nada é
          apagado por atraso.
        </>
      ) : (
        "Fale com quem administra a empresa."
      )}
    </section>
  );
}
