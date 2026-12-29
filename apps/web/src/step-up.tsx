import { useEffect, useState } from "react";
import { ActionDrawer } from "./action-drawer";
import { ActionButton } from "./module-experience";

type Ask = {
  enrolled: boolean;
  answer: (confirmed: boolean) => void;
};

// The session may renew while the person looks for the code.
let session = "";
const signedOut = new Set<() => void>();

export const sessionToken = () => session;
export const whenSignedOut = (listener: () => void) => {
  signedOut.add(listener);
};
let ask: ((value: Ask) => void) | undefined;
// Requests refused at the same moment share one question.
let asking: Promise<boolean> | undefined;

function confirmation(enrolled: boolean) {
  asking ??= new Promise<boolean>((answer) => {
    if (ask) ask({ enrolled, answer });
    else answer(false);
  }).finally(() => {
    asking = undefined;
  });
  return asking;
}

// Calls the API. When it says that only the authenticator is missing, asks the
// person for the code and repeats the same request.
export async function request(
  path: string,
  init: RequestInit = {},
  timeout?: number,
): Promise<Response> {
  const attempt = (headers = init.headers) =>
    fetch(path, {
      ...init,
      ...(headers ? { headers } : {}),
      ...(timeout ? { signal: AbortSignal.timeout(timeout) } : {}),
    });
  const response = await attempt();
  if (response.status !== 403) return response;
  const { code } = (await response
    .clone()
    .json()
    .catch(() => ({}))) as { code?: string };
  if (code !== "step_up_required" && code !== "authenticator_required")
    return response;
  const headers = new Headers(init.headers);
  if (
    !headers.has("Authorization") ||
    !(await confirmation(code === "step_up_required"))
  )
    return response;
  headers.set("Authorization", "Bearer " + session);
  return attempt(headers);
}

export function StepUp({
  token,
  onEnroll,
}: {
  token: string;
  onEnroll: () => void;
}) {
  const [pending, setPending] = useState<Ask>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    session = token;
  }, [token]);
  useEffect(() => {
    ask = (value) => {
      setProblem("");
      setPending(value);
    };
    return () => {
      ask = undefined;
      session = "";
      for (const listener of signedOut) listener();
    };
  }, []);
  if (!pending) return null;
  const finish = (confirmed: boolean) => {
    setPending(undefined);
    pending.answer(confirmed);
  };
  async function confirm(code: string) {
    setBusy(true);
    setProblem("");
    try {
      const response = await fetch("/v1/mfa/step-up", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + session,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ code }),
        signal: AbortSignal.timeout(10000),
      });
      if (response.ok) finish(true);
      else
        setProblem(
          response.status === 429
            ? "Muitas tentativas. Espere um minuto e tente de novo."
            : "O código não foi aceito. Espere o próximo e tente de novo.",
        );
    } catch {
      setProblem("Não foi possível confirmar. Tente de novo.");
    } finally {
      setBusy(false);
    }
  }
  return pending.enrolled ? (
    <ActionDrawer title="Confirme que é você" onClose={() => finish(false)}>
      <form
        className="km-source-form"
        aria-label="Confirmar com o autenticador"
        onSubmit={(event) => {
          event.preventDefault();
          void confirm(
            String(new FormData(event.currentTarget).get("code")).trim(),
          );
        }}
      >
        <label>
          Código do aplicativo autenticador
          <input
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            autoFocus
          />
          <small>
            Esta ação pede uma confirmação. Ela vale por 10 minutos.
          </small>
        </label>
        {problem && <p role="alert">{problem}</p>}
        <ActionButton kind="primary" type="submit" disabled={busy}>
          Confirmar
        </ActionButton>
      </form>
    </ActionDrawer>
  ) : (
    <ActionDrawer title="Ative o autenticador" onClose={() => finish(false)}>
      <p>
        Esta ação pede um código do aplicativo autenticador, e sua conta ainda
        não tem um. Ative em “Minha conta” e repita a ação.
      </p>
      <ActionButton
        kind="primary"
        onClick={() => {
          finish(false);
          onEnroll();
        }}
      >
        Abrir Minha conta
      </ActionButton>
    </ActionDrawer>
  );
}
