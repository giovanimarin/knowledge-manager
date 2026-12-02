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
  proof_until: string;
  expires_at: string | null;
  revoked_at: string | null;
};

type Installation = { id: string; name: string; provider: string };

export function ChannelLinks({ request }: { request: Request }) {
  const [links, setLinks] = useState<Link[]>();
  const [options, setOptions] = useState<Installation[]>([]);
  const [proof, setProof] = useState<string>();
  const [problem, setProblem] = useState("");
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    void Promise.all([
      request<Link[]>("/channel-links"),
      request<Installation[]>("/channel-links/options"),
    ]).then(
      ([result, installations]) => {
        if (current) {
          setLinks(result);
          setOptions(installations);
        }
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
          Instalação autorizada
          <select name="installation" required disabled={!options.length}>
            {options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name} · {option.provider}
              </option>
            ))}
          </select>
        </label>
        <button disabled={busy || !options.length}>
          Gerar código de vínculo
        </button>
      </form>
      {proof && (
        <label>
          Envie este comando no canal em até cinco minutos
          <input readOnly value={"/vincular " + proof} />
        </label>
      )}
      {problem && <p role="alert">{problem}</p>}
      {links && !options.length && <p>Nenhuma instalação ativa disponível.</p>}
      {links?.length === 0 && <p>Nenhum vínculo registrado.</p>}
      {links && (
        <ul>
          {links.map((item) => (
            <li key={item.id}>
              {options.find((option) => option.id === item.installation_id)
                ?.name ?? "Instalação indisponível"}{" "}
              ·{" "}
              {item.revoked_at
                ? "Revogado"
                : new Date(item.expires_at ?? item.proof_until) <= new Date()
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
