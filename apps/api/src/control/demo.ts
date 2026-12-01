import { IdentityError } from "../identity/security.js";

const examples = [
  {
    id: "access",
    title: "Acesso da equipe",
    excerpt:
      "Solicite ao administrador um convite e configure a autenticação em dois fatores.",
    terms: "acesso convite segurança login equipe",
  },
  {
    id: "publish",
    title: "Publicação de documentos",
    excerpt:
      "Edite o rascunho e encaminhe para revisão antes de publicar na Wiki.",
    terms: "publicação documento edição wiki governança",
  },
  {
    id: "source",
    title: "Fontes e permissões",
    excerpt:
      "A recuperação considera a autorização atual sobre cada documento publicado.",
    terms: "fontes busca chat ia permissão",
  },
];

const words = (query: string) =>
  query
    .normalize("NFD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

export function demo(query: URLSearchParams) {
  const value = query.get("q") ?? "";
  if (value.length > 120) throw new IdentityError(400);
  const tokens = words(value);
  const entries = examples.filter((item) =>
    tokens.every((token) => words(item.terms).includes(token)),
  );
  return {
    uploadAllowed: false,
    entries: entries.map(({ id, title, excerpt }) => ({ id, title, excerpt })),
  };
}
