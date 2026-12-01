import { useEffect, useState, type FormEvent } from "react";

type Request = <T>(
  path: string,
  method?: string,
  data?: Record<string, unknown>,
) => Promise<T>;

export function PublicTrial({
  request,
  onConfirmed,
}: {
  request: Request;
  onConfirmed: (tenant: string) => void;
}) {
  const [proof] = useState(() =>
    new URLSearchParams(location.hash.slice(1)).get("confirmarTrial"),
  );
  const [enabled, setEnabled] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void request<{ enabled: boolean }>("/public-trials")
      .then((result) => {
        if (active) setEnabled(result.enabled);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [request]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError("");
    try {
      if (proof) {
        const result = await request<{ tenant: string }>(
          "/public-trials/confirmation",
          "POST",
          { ...fields, proof },
        );
        history.replaceState(null, "", location.pathname + location.search);
        onConfirmed(result.tenant);
      } else {
        await request("/public-trials", "POST", fields);
      }
      setDone(true);
    } catch {
      setError(
        proof
          ? "Não foi possível confirmar. Confira a senha e a validade do link."
          : "Não foi possível solicitar o trial. Tente novamente mais tarde.",
      );
    } finally {
      setBusy(false);
    }
  }

  if (!enabled && !proof) return null;
  return (
    <details open={proof ? true : undefined}>
      <summary>
        {proof ? "Confirmar o trial" : "Experimentar por 14 dias"}
      </summary>
      {done ? (
        <p role="status">
          {proof
            ? "Empresa criada. Entre com seu e-mail e senha."
            : "Se o pedido estiver elegível, a confirmação chegará por e-mail."}
        </p>
      ) : (
        <form onSubmit={(event) => void submit(event)}>
          {proof ? (
            <>
              <label>
                Senha
                <input
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  required
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  name="termsRevision"
                  value="v1"
                  required
                />
                Confirmo os termos de uso da empresa, versão 1.
              </label>
            </>
          ) : (
            <>
              <p>
                Até 10 colaboradores, 1 GB e R$ 20 de crédito inicial. Sem
                cartão.
              </p>
              <label>
                Empresa <input name="company" maxLength={160} required />
              </label>
              <label>
                Seu nome <input name="owner" maxLength={160} required />
              </label>
              <label>
                Seu e-mail <input name="email" type="email" required />
              </label>
            </>
          )}
          <button disabled={busy}>
            {proof ? "Confirmar e criar empresa" : "Enviar link de confirmação"}
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
