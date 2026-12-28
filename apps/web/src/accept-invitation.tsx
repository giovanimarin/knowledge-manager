import { useEffect, useState } from "react";
import { refusal } from "./problem";

type Preview = { organization: string; name: string; email: string };

// Opened from the invitation link: the person only chooses a password.
export function AcceptInvitation({
  proof,
  terms,
  busy,
  onAccept,
  onDiscard,
}: {
  proof: string;
  terms: boolean;
  busy: boolean;
  onAccept: (email: string, fields: Record<string, unknown>) => void;
  onDiscard: () => void;
}) {
  const [preview, setPreview] = useState<Preview>();
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let active = true;
    void fetch("/v1/invitations/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ proof }),
    })
      .then(async (response) => {
        if (response.status === 401 || response.status === 400)
          throw new Error(
            "Este convite venceu, já foi usado ou foi trocado por outro. Peça um novo link a quem convidou você.",
          );
        if (!response.ok) throw await refusal(response);
        const result = (await response.json()) as Preview;
        if (active) setPreview(result);
      })
      .catch((error: Error) => {
        if (active) setProblem(error.message);
      });
    return () => {
      active = false;
    };
  }, [proof]);
  if (problem)
    return (
      <>
        <p role="alert">{problem}</p>
        <button type="button" className="km-secondary" onClick={onDiscard}>
          Já tenho acesso
        </button>
      </>
    );
  if (!preview) return <p role="status">Abrindo o convite…</p>;
  return (
    <form
      aria-label="Aceitar convite"
      onSubmit={(event) => {
        event.preventDefault();
        onAccept(preview.email, {
          proof,
          ...Object.fromEntries(new FormData(event.currentTarget)),
        });
      }}
    >
      <p>
        {preview.name}, este convite abre{" "}
        <strong>{preview.organization}</strong>. Crie uma senha para entrar.
      </p>
      <label>
        E-mail{" "}
        <input
          type="email"
          value={preview.email}
          readOnly
          autoComplete="username"
        />
      </label>
      <label>
        Crie uma senha{" "}
        <input
          name="password"
          type="password"
          minLength={12}
          required
          autoFocus
          autoComplete="new-password"
        />
        <small>Use pelo menos 12 caracteres.</small>
      </label>
      {terms && (
        <label>
          <input type="checkbox" name="termsRevision" value="v1" required />
          Confirmo os termos de uso da empresa, versão 1.
        </label>
      )}
      <button disabled={busy}>Entrar</button>
    </form>
  );
}
