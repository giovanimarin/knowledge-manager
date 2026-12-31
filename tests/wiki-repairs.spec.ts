import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

type Fixture = {
  tenant: string;
  password: string;
  email: string;
  workspaceEmail: string;
  repairs: string;
};
async function fixture() {
  const path = process.env.KM_WIKI_BROWSER_FIXTURE;
  if (!path) throw new Error("Run scripts/integration.sh.");
  return JSON.parse(await readFile(path, "utf8")) as Fixture;
}

async function login(page: Page, reader = false) {
  const { tenant, password, email, workspaceEmail } = await fixture();
  await page.goto("/");
  await page.getByLabel("Identificador da organização").fill(tenant);
  await page
    .getByLabel("E-mail", { exact: true })
    .fill(reader ? email : workspaceEmail);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  const entered = page.waitForResponse(
    (response) =>
      response.url().endsWith("/v1/sessions") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  const { accessToken } = (await (await entered).json()) as {
    accessToken: string;
  };
  const wiki = page.getByRole("region", { name: "Wiki" });
  await expect(wiki.getByRole("heading", { name: "Wiki" })).toBeVisible();
  const call = async (method: string, path: string, data?: unknown) => {
    const response = await page.request.fetch("/v1" + path, {
      method,
      headers: { Authorization: "Bearer " + accessToken },
      ...(data === undefined ? {} : { data }),
    });
    expect(response.ok(), method + " " + path).toBe(true);
    return response.json();
  };
  return { wiki, call };
}

const space = "Espaço dos reparos";
const block = (kind: string, text: string, more = {}) => ({
  id: crypto.randomUUID(),
  kind,
  text,
  ...more,
});
const rich = () => [
  block("text", "Texto **forte** e *leve*"),
  block("table", "Item|Valor\nUm|1"),
  block("mermaid", "flowchart LR\nA --> B"),
  block("text", '<img src="x" onerror="window.invaded=1"><b>cru</b>'),
  block("link", "Manual", { url: "https://example.invalid/manual" }),
];
async function openPage(page: Page, title: string) {
  const { wiki, call } = await login(page);
  const { repairs } = await fixture();
  const blocks = rich();
  const created = (await call("POST", "/wiki/pages", {
    spaceId: repairs,
    title,
    blocks,
  })) as { id: string };
  await wiki.getByRole("button", { name: space, exact: true }).click();
  await wiki.getByRole("button", { name: "Abrir " + title }).click();
  const article = wiki.getByRole("article");
  await expect(article.getByRole("heading", { name: title })).toBeVisible();
  const reading = article.getByRole("group", { name: "Conteúdo do documento" });
  return { wiki, call, article, reading, blocks, id: created.id };
}
type Opened = Awaited<ReturnType<typeof openPage>>;
async function connect({ article }: Opened) {
  await article.getByText("Abrir editor colaborativo", { exact: true }).click();
  await article.getByRole("button", { name: "Conectar ao editor" }).click();
  const editor = article.getByRole("region", { name: "Editor colaborativo" });
  await expect(editor.getByRole("status").first()).toHaveText(
    "Alterações salvas",
  );
  return editor;
}

test("reading shows the format and never runs what is written", async ({
  page,
}) => {
  const { reading, article } = await openPage(page, "Leitura formatada");
  await expect(reading.locator("strong")).toHaveText("forte");
  await expect(reading.locator("em")).toHaveText("leve");
  await expect(reading.getByRole("cell", { name: "Valor" })).toBeVisible();
  await expect(
    reading.getByRole("img", { name: "Diagrama Mermaid" }),
  ).toBeVisible();
  await expect(reading.getByRole("link", { name: "Manual" })).toHaveAttribute(
    "href",
    "https://example.invalid/manual",
  );
  await expect(reading).toContainText("<b>cru</b>");
  expect(await reading.locator("b").count()).toBe(0);
  expect(await page.evaluate(() => "invaded" in window)).toBe(false);
  await article.getByText("Editar documento", { exact: true }).click();
  await expect(article.getByLabel("Tabela 1", { exact: true })).toBeVisible();
  for (const [name, width, theme] of [
    ["desktop-light", 1440, "light"],
    ["desktop-dark", 1440, "dark"],
    ["mobile-light", 390, "light"],
    ["mobile-dark", 390, "dark"],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByLabel("Tema", { exact: true }).selectOption(theme);
    await expect(page.locator("html")).toHaveAttribute("data-km-theme", theme);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      ),
    ).toBe(false);
    await page.screenshot({
      path: `artifacts/wiki-repairs/reading-${name}.png`,
      fullPage: true,
    });
  }
});

test("the simple form changes only what was edited", async ({ page }) => {
  const opened = await openPage(page, "Formulário simples");
  const { article, call, id, blocks } = opened;
  const stored = async () =>
    ((await call("GET", "/wiki/pages/" + id)) as { blocks: unknown[] }).blocks;
  await article.getByText("Editar documento", { exact: true }).click();
  await article.getByLabel("Título", { exact: true }).fill("Só o título mudou");
  await article.getByRole("button", { name: "Salvar documento" }).click();
  await expect(
    article.getByRole("heading", { name: "Só o título mudou" }),
  ).toBeVisible();
  expect(await stored()).toEqual(blocks);
  await article
    .getByLabel("Tabela 1", { exact: true })
    .fill("Item|Valor\nUm|2");
  await article.getByRole("button", { name: "Salvar documento" }).click();
  await expect(
    opened.reading.getByRole("cell", { name: "2", exact: true }),
  ).toBeVisible();
  expect(await stored()).toEqual(
    blocks.map((entry, index) =>
      index === 1 ? { ...entry, text: "Item|Valor\nUm|2" } : entry,
    ),
  );
});

test("reading and the form follow the editor and keep what is being typed", async ({
  page,
}) => {
  const opened = await openPage(page, "Página que acompanha");
  const { article, reading } = opened;
  await article.getByText("Editar documento", { exact: true }).click();
  await article.getByLabel("Tags").fill("em-andamento");
  await article.getByLabel("Mermaid 1", { exact: true }).fill("Meu rascunho");
  const editor = await connect(opened);
  await editor
    .getByRole("textbox", { name: "Tabela 2" })
    .fill("Item|Valor\nUm|Escrito no editor");
  await expect(
    reading.getByRole("cell", { name: "Escrito no editor" }),
  ).toBeVisible();
  await expect(article.getByLabel("Tabela 1", { exact: true })).toHaveValue(
    "Item|Valor\nUm|Escrito no editor",
  );
  await expect(article.getByLabel("Tags")).toHaveValue("em-andamento");
  // The same block, changed in both places, is never lost in silence.
  await editor
    .getByRole("textbox", { name: "Mermaid 3" })
    .fill("flowchart LR\nB --> C");
  const warning = article.getByRole("alert").filter({ hasText: "mudou" });
  await expect(warning).toContainText("Meu rascunho");
  const saving = article.getByRole("button", { name: "Salvar documento" });
  await expect(saving).toBeDisabled();
  await warning.getByRole("button", { name: "Descartar meu texto" }).click();
  await saving.click();
  await expect(saving).toBeEnabled();
  await expect(opened.wiki.getByRole("alert")).toHaveCount(0);
  const saved = (await opened.call("GET", "/wiki/pages/" + opened.id)) as {
    tags: string[];
    blocks: { kind: string; text: string }[];
  };
  expect(saved.tags).toEqual(["em-andamento"]);
  expect(saved.blocks[1]!.text).toContain("Escrito no editor");
  expect(saved.blocks[2]).toMatchObject({
    kind: "mermaid",
    text: "flowchart LR\nB --> C",
  });
});

test("the policy opens as it is, and names replace codes", async ({ page }) => {
  const opened = await openPage(page, "Política e revisão");
  const { repairs } = await fixture();
  const editor = await connect(opened);
  await editor
    .getByText("Versões, revisão e publicação", { exact: true })
    .click();
  const refuse = "**/v1/editor/spaces/*/policy";
  await page.route(refuse, (route) => route.abort());
  await editor.getByText("Política do espaço", { exact: true }).click();
  await expect(editor.getByRole("alert")).toContainText(
    "Não foi possível ler a política",
  );
  await expect(
    editor.getByRole("button", { name: "Salvar política" }),
  ).toHaveCount(0);
  await page.unroute(refuse);
  await editor.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(editor.getByLabel("Exigir aprovação")).toBeChecked();
  const days = editor.getByLabel("Retenção de versões em dias");
  await expect(days).toHaveValue("90");
  await days.fill("120");
  await editor.getByRole("button", { name: "Salvar política" }).click();
  await expect(editor.getByText("Política salva.")).toBeVisible();
  expect(await opened.call("GET", `/editor/spaces/${repairs}/policy`)).toEqual({
    approval_required: true,
    retention_days: 120,
  });

  await editor.getByRole("button", { name: "Carregar versões" }).click();
  await expect(editor.getByText("Autor Workspace FR").first()).toBeVisible();
  await editor
    .getByRole("button", { name: "Escolher quem vai revisar" })
    .click();
  await editor
    .getByLabel("Quem vai revisar")
    .selectOption({ label: "Leitura da wiki" });
  await editor.getByRole("button", { name: "Solicitar revisão" }).click();
  await expect(
    editor.getByRole("listitem").filter({ hasText: "Aguardando" }),
  ).toContainText("Leitura da wiki");
  await expect(editor.getByRole("button", { name: "Aprovar" })).toHaveCount(0);
});

test("comment, file, relation and space leave after a confirmation", async ({
  page,
  browser,
}) => {
  const title = "Página dos botões";
  const { wiki, call, article, id } = await openPage(page, title);
  const { repairs } = await fixture();
  const other = (await call("POST", "/wiki/pages", {
    spaceId: repairs,
    title: "Página vizinha",
  })) as { id: string };
  const at = "/wiki/pages/" + id;
  await call("POST", at + "/comments", { text: "Comentário a excluir" });
  await call("POST", at + "/relations", {
    targetId: other.id,
    type: "dependency",
  });
  await call("POST", at + "/attachments", {
    filename: "nota.txt",
    contentType: "text/plain",
    data: Buffer.from("Nota").toString("base64"),
  });
  await wiki.getByRole("button", { name: "Voltar à biblioteca" }).click();
  await wiki.getByRole("button", { name: space, exact: true }).click();
  await wiki.getByRole("button", { name: "Abrir " + title }).click();
  for (const [panel, action, text] of [
    ["Comentários", "Excluir comentário", "Comentário a excluir"],
    ["Anexos", "Excluir anexo", "nota.txt"],
    ["Relações", "Excluir relação", "Dependência"],
  ] as const) {
    await article.getByRole("button", { name: panel, exact: true }).click();
    const drawer = page.getByRole("dialog", { name: panel });
    const item = drawer.getByRole("listitem").filter({ hasText: text });
    page.once("dialog", (dialog) => void dialog.dismiss());
    await item.getByRole("button", { name: action }).click();
    await expect(item).toBeVisible();
    page.once("dialog", (dialog) => void dialog.accept());
    await item.getByRole("button", { name: action }).click();
    await expect(item).toHaveCount(0);
    await drawer
      .getByRole("button", { name: "Fechar painel de ações" })
      .click();
  }

  page.once("dialog", (dialog) => void dialog.accept());
  await wiki
    .getByRole("button", { name: "Mover documento para a lixeira" })
    .click();
  await wiki.getByRole("button", { name: "Abrir lixeira" }).click();
  const trash = wiki.getByRole("region", { name: "Lixeira" });
  await expect(trash).toContainText("Documento · " + title);

  await wiki.getByRole("button", { name: "Renomear espaço" }).click();
  const naming = page.getByRole("dialog", { name: "Renomear espaço" });
  await naming.getByLabel("Novo nome").fill("Espaço com nome novo");
  await naming.getByRole("button", { name: "Salvar nome" }).click();
  await expect(
    wiki.getByRole("heading", { name: "Espaço com nome novo" }),
  ).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept());
  await wiki.getByRole("button", { name: "Excluir espaço" }).click();
  const gone = trash
    .getByRole("listitem")
    .filter({ hasText: "Espaço · Espaço com nome novo" });
  await expect(gone).toBeVisible();
  await expect(
    wiki.getByRole("button", { name: "Abrir Página vizinha" }),
  ).toHaveCount(0);
  await page.screenshot({
    path: "artifacts/wiki-repairs/trash.png",
    fullPage: true,
  });

  // The page restored before its space explains the order.
  await trash
    .getByRole("listitem")
    .filter({ hasText: title })
    .getByRole("button", { name: "Restaurar" })
    .click();
  await expect(wiki.getByRole("alert")).toContainText("restaure-o primeiro");

  // Who reads the space but does not manage it sees none of its trash.
  const context = await browser.newContext();
  try {
    const reader = await login(await context.newPage(), true);
    await reader.wiki.getByRole("button", { name: "Abrir lixeira" }).click();
    await expect(
      reader.wiki.getByRole("region", { name: "Lixeira" }),
    ).not.toContainText("nome novo");
  } finally {
    await context.close();
  }
  await gone.getByRole("button", { name: "Restaurar" }).click();
  await expect(
    wiki.getByRole("button", { name: "Espaço com nome novo", exact: true }),
  ).toBeVisible();
  await call("DELETE", "/wiki/spaces/" + repairs);
});
