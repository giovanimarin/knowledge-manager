import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import type { Workspace } from "./workspace-navigation";

// What is left for the organization to start answering. Each person sees only
// the steps their role allows, and the list disappears when nothing is left.
export function FirstSteps({
  token,
  admin,
  hasKnowledge,
  mayAdd,
  onNavigate,
  onAddKnowledge,
  onInvite,
}: {
  token: string;
  admin: boolean;
  hasKnowledge: boolean;
  mayAdd: boolean;
  onNavigate: (module: Workspace) => void;
  onAddKnowledge: () => void;
  onInvite: () => void;
}) {
  const [asked, setAsked] = useState<boolean>();
  const [invited, setInvited] = useState<boolean>();
  useEffect(() => {
    const controller = new AbortController();
    async function load<T>(path: string) {
      const response = await fetch("/v1" + path, {
        headers: { Authorization: "Bearer " + token },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error();
      return (await response.json()) as T;
    }
    // Without an answer the step stays hidden instead of showing a guess.
    void load<unknown[]>("/conversations").then(
      (items) => setAsked(items.length > 0),
      () => undefined,
    );
    if (admin)
      void Promise.all([
        load<unknown[]>("/members"),
        load<{ pending: unknown[] }>("/members/invitations"),
      ]).then(
        ([members, { pending }]) =>
          setInvited(members.length > 1 || pending.length > 0),
        () => undefined,
      );
    return () => controller.abort();
  }, [token, admin]);

  const steps = [
    ...(mayAdd
      ? [
          {
            title: "Adicionar conhecimento",
            text: "Envie um arquivo, conecte uma fonte ou escreva na Wiki.",
            done: hasKnowledge,
            action: onAddKnowledge,
          },
        ]
      : []),
    ...(asked !== undefined && (hasKnowledge || mayAdd)
      ? [
          {
            title: "Fazer uma pergunta",
            text: "O Chat responde com o conteúdo que você pode ver e mostra a fonte.",
            done: asked,
            action: () => onNavigate("chat"),
          },
        ]
      : []),
    ...(invited !== undefined
      ? [
          {
            title: "Convidar alguém",
            text: "Escolha o que a pessoa poderá fazer e envie o link.",
            done: invited,
            action: onInvite,
          },
        ]
      : []),
  ];
  const next = steps.find(({ done }) => !done);
  if (!next) return null;
  return (
    <section className="km-first-steps" aria-label="Primeiros passos">
      <h3>Primeiros passos</h3>
      <ol>
        {steps.map((step) => (
          <li key={step.title} data-done={step.done}>
            <span aria-hidden="true">
              {step.done ? <Check size={16} /> : steps.indexOf(step) + 1}
            </span>
            <div>
              <strong>{step.title}</strong>
              <p>{step.done ? "Feito." : step.text}</p>
            </div>
            {!step.done && (
              <button
                type="button"
                className={step === next ? "km-primary-action" : ""}
                aria-label={"Começar: " + step.title}
                onClick={step.action}
              >
                Começar
              </button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
