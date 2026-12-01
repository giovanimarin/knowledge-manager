import { useEffect, useState, type FormEvent } from "react";

type Request = <T>(
  path: string,
  method?: string,
  data?: Record<string, unknown>,
) => Promise<T>;

type Link = {
  id: string;
  installation_id: string;
  provider_subject: string | null;
  expires_at: string | null;
  revoked_at: string | null;
};

export function ChannelLinks({ request }: { request: Request }) {
  const [links, setLinks] = useState<Link[]>();
  const [proof, setProof] = useState<string>();
  const [problem, setProblem] = useState("");
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    void request<Link[]>("/channel-links").then(
      (result) => {
        if (current) setLinks(result);
      },
      () => {
        if (current) setProblem("Não foi possível carregar os vínculos.");
      },
    );
    return () => {
      current = false;
    };
  }, [request, index]);

  async function update(installation: string, revoke?: string) {
    setBusy(true);
    setProof(undefined);
    setProblem("");
    try {
      if (revoke) await request("/channel-links/" + revoke, "DELETE");
      else {
        const result = await request<{ proof: string }>(
          "/channel-links",
          "POST",
          {
            installationId: installation,
          },
        );
        setProof(result.proof);
      }
      setIndex((value) => value + 1);
    } catch {
      setProblem("Operação recusada. Confirme suas permissões e o MFA.");
    } finally {
      setBusy(false);
    }
  }

  function link(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void update(String(fields.get("installation")));
  }

  return (
    <section aria-label="Vínculos pessoais">
      <h3>Vínculos pessoais</h3>
      <form onSubmit={link}>
        <label>
          Identificador da instalação autorizada
          <input name="installation" required />
        </label>
        <button disabled={busy}>Gerar código de vínculo</button>
      </form>
      {proof && (
        <label>
          Envie este comando no canal em até cinco minutos
          <input readOnly value={"/vincular " + proof} />
        </label>
      )}
      {problem && <p role="alert">{problem}</p>}
      {links?.length === 0 && <p>Nenhum vínculo registrado.</p>}
      {links && (
        <ul>
          {links.map((item) => (
            <li key={item.id}>
              {item.installation_id} ·{" "}
              {item.revoked_at
                ? "Revogado"
                : item.expires_at && new Date(item.expires_at) <= new Date()
                  ? "Expirado"
                  : item.provider_subject
                    ? "Vinculado"
                    : "Pendente"}
              {!item.revoked_at && (
                <button
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm("Revogar este vínculo?"))
                      void update("", item.id);
                  }}
                >
                  Revogar vínculo
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
