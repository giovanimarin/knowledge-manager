import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

async function login(page: Page, workspace = false) {
  const fixture = process.env.KM_WIKI_BROWSER_FIXTURE;
  if (!fixture)
    throw new Error(
      "Run scripts/integration.sh to provision the wiki browser fixture.",
    );
  const { tenant, email, password, hiddenSpace, workspaceEmail } = JSON.parse(
    await readFile(fixture, "utf8"),
  ) as {
    tenant: string;
    email: string;
    password: string;
    hiddenSpace: string;
    workspaceEmail: string;
  };
  await page.goto("/");
  await page.getByLabel("Identificador da organização").fill(tenant);
  await page
    .getByLabel("E-mail", { exact: true })
    .fill(workspace ? workspaceEmail : email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  const signIn = page.waitForResponse(
    (response) =>
      response.url().endsWith("/v1/sessions") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  const { accessToken } = (await (await signIn).json()) as {
    accessToken: string;
  };
  const wiki = page.getByRole("region", { name: "Wiki" });
  await expect(wiki.getByRole("heading", { name: "Wiki" })).toBeVisible();
  return { wiki, hiddenSpace, accessToken };
}

test("U3 opens an authorized document, adds a comment and previews a clean attachment", async ({
  page,
}) => {
  const { wiki } = await login(page);
  await expect(
    wiki.getByRole("button", { name: "Recuperação", exact: true }),
  ).toHaveCount(0);
  await wiki.getByLabel("Buscar documentos").fill("Access checklist");
  await wiki.getByRole("button", { name: "Buscar", exact: true }).click();
  await wiki
    .getByRole("button", { name: "Política de acesso", exact: true })
    .click();
  await expect(
    wiki.getByRole("heading", { name: "Política de acesso" }),
  ).toBeVisible();
  await wiki.getByRole("button", { name: "Anexos", exact: true }).click();
  const attachments = page.getByRole("dialog", { name: "Anexos" });
  await attachments.getByLabel("Arquivos").setInputFiles({
    name: "navegador.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Prévia segura"),
  });
  await attachments.getByRole("button", { name: "Enviar anexos" }).click();
  const attachment = attachments
    .getByRole("listitem")
    .filter({ hasText: "navegador.txt" });
  await expect(
    attachment.getByRole("button", { name: "Prévia de texto" }),
  ).toBeVisible();
  await attachment.getByRole("button", { name: "Prévia de texto" }).click();
  await expect(
    attachments.getByRole("region", { name: "Prévia do anexo" }),
  ).toContainText("Prévia segura");
  await attachments
    .getByRole("button", { name: "Fechar painel de ações" })
    .click();
  await wiki.getByRole("button", { name: "Comentários", exact: true }).click();
  const comments = page.getByRole("dialog", { name: "Comentários" });
  await comments
    .getByLabel("Novo comentário")
    .fill("Comentário pelo navegador");
  await comments.getByLabel("Bloco do comentário").selectOption({ index: 1 });
  await comments.getByRole("button", { name: "Comentar", exact: true }).click();
  await expect(
    comments.getByText("Comentário pelo navegador", { exact: true }),
  ).toBeVisible();
  const thread = comments
    .getByRole("listitem")
    .filter({ hasText: "Comentário pelo navegador" });
  await expect(thread).toContainText("Comentário no bloco");
  await thread.getByRole("button", { name: "Resolver comentário" }).click();
  await expect(
    thread.getByRole("button", { name: "Reabrir comentário" }),
  ).toBeVisible();
  await thread.getByText("Histórico do comentário").click();
  await expect(
    thread.getByText("Comentário pelo navegador · Aberto"),
  ).toBeVisible();
});

test("U4 imports a draft, exposes export losses and denies another space", async ({
  page,
}) => {
  const { wiki, hiddenSpace } = await login(page);
  await expect(
    wiki.getByRole("button", { name: "Pesquisa", exact: true }),
  ).toHaveCount(0);
  await wiki.getByRole("button", { name: "Operações", exact: true }).click();
  const openTransfer = () =>
    wiki.getByRole("button", { name: "Importação e exportação" }).click();
  const transfer = page.getByRole("dialog", {
    name: "Importação e exportação",
  });
  const closeTransfer = () =>
    transfer.getByRole("button", { name: "Fechar painel de ações" }).click();
  await openTransfer();
  await transfer.getByLabel("Formato de importação").selectOption("html");
  await transfer.getByLabel("Arquivo de importação").setInputFiles({
    name: "Guia-browser.html",
    mimeType: "text/html",
    buffer: Buffer.from(
      "<h1>Exemplo</h1><p>Café e ação</p><script>não renderizar</script>",
    ),
  });
  await transfer.getByRole("button", { name: "Importar arquivo" }).click();
  await expect(transfer.getByRole("status")).toHaveText(
    "Importação concluída como rascunho.",
  );
  await closeTransfer();
  await wiki.getByRole("button", { name: "Guia-browser", exact: true }).click();
  await expect(wiki.getByRole("article")).toContainText("Café e ação");
  await expect(wiki.getByRole("article")).not.toContainText("não renderizar");
  await openTransfer();
  await transfer.getByLabel("Formato de exportação").selectOption("word");
  await transfer.getByRole("button", { name: "Exportar documento" }).click();
  await expect(transfer.getByRole("status")).toHaveText(
    "Exportação concluída.",
  );
  const download = page.waitForEvent("download");
  await transfer.getByRole("button", { name: /Baixar .*\.docx$/ }).click();
  await expect((await download).suggestedFilename()).toMatch(/\.docx$/);
  await transfer.getByLabel("Formato de importação").selectOption("html");
  await transfer.getByLabel("Arquivo de importação").setInputFiles({
    name: "Bloqueado.html",
    mimeType: "text/html",
    buffer: Buffer.from("<p>Conteúdo de teste</p>"),
  });
  await page.route(
    "**/v1/wiki/import-jobs",
    (route) =>
      route.continue({
        postData: JSON.stringify({
          ...route.request().postDataJSON(),
          spaceId: hiddenSpace,
        }),
      }),
    { times: 1 },
  );
  await transfer.getByRole("button", { name: "Importar arquivo" }).click();
  await expect(transfer.getByRole("alert")).toHaveText(
    "Operação indisponível para este acesso.",
  );
  await closeTransfer();
  page.once("dialog", (dialog) => void dialog.accept());
  await wiki
    .getByRole("button", { name: "Mover documento para a lixeira" })
    .click();
  await expect(
    wiki.getByRole("button", { name: "Guia-browser", exact: true }),
  ).toHaveCount(0);
  await wiki.getByRole("button", { name: "Abrir lixeira" }).click();
  const trash = wiki.getByRole("region", { name: "Lixeira" });
  await trash.getByRole("button", { name: "Restaurar", exact: true }).click();
  await expect(
    wiki.getByRole("button", { name: "Guia-browser", exact: true }),
  ).toBeVisible();
});

test("U5 starts a chat on mobile and reopens the persisted turn", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await page.getByRole("button", { name: "Chat web", exact: true }).click();
  const chat = page.getByRole("region", { name: "Chat com o conhecimento" });
  await chat.getByRole("button", { name: "Expandir painel" }).click();
  await chat.getByRole("button", { name: "Nova conversa" }).click();
  await chat.getByLabel("Mensagem").fill("pergunta sintética de chat");
  await chat.getByRole("button", { name: "Enviar mensagem" }).click();
  await expect(
    chat.getByText("pergunta sintética de chat", { exact: false }),
  ).toBeVisible();
  await expect(
    chat.getByRole("button", { name: "Editar em novo ramo" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Wiki", exact: true }).click();
  await page.getByRole("button", { name: "Chat web", exact: true }).click();
  await chat.getByRole("button", { name: "Expandir painel" }).click();
  await chat
    .getByRole("complementary", { name: "Histórico de conversas" })
    .getByRole("list")
    .getByRole("button", { name: "Nova conversa", exact: true })
    .first()
    .click();
  await expect(
    chat.getByText("pergunta sintética de chat", { exact: false }),
  ).toBeVisible();
});

test("FR-01A creates a space, edits and publishes a searchable page", async ({
  page,
}) => {
  const denied = await login(page);
  await expect(
    denied.wiki.getByText("Criação de espaços indisponível"),
  ).toBeVisible();
  await expect(
    denied.wiki.getByText("Criar espaço", { exact: true }),
  ).toHaveCount(0);
  const rejected = await page.request.post("/v1/wiki/spaces", {
    headers: { Authorization: "Bearer " + denied.accessToken },
    data: { title: "Espaço sem concessão" },
  });
  expect(rejected.status()).toBe(404);
  const { wiki } = await login(page, true);
  const title = "Espaço consolidação FR";
  await wiki.getByRole("button", { name: "Novo espaço", exact: true }).click();
  await wiki.getByLabel("Nome do espaço").fill(title);
  const creation = page.waitForResponse(
    (response) =>
      response.url().endsWith("/v1/wiki/spaces") &&
      response.request().method() === "POST",
  );
  await wiki.getByRole("button", { name: "Criar espaço", exact: true }).click();
  expect((await creation).ok()).toBe(true);
  await login(page, true);
  await wiki.getByRole("button", { name: title, exact: true }).click();
  await wiki.getByText("Criar documento", { exact: true }).first().click();
  await wiki.getByLabel("Título", { exact: true }).fill("Documento FR inicial");
  await wiki
    .getByLabel("Conteúdo", { exact: true })
    .fill("Conteúdo FR inicial");
  await wiki.getByRole("button", { name: "Criar documento" }).click();
  const article = wiki.getByRole("article");
  await expect(article).toContainText("Documento FR inicial");
  await article.getByText("Editar documento", { exact: true }).click();
  await article
    .getByLabel("Título", { exact: true })
    .fill("Documento FR revisto");
  await article.getByRole("button", { name: "Salvar documento" }).click();
  await expect(article).toContainText("Documento FR revisto");
  await article.getByText("Abrir editor colaborativo", { exact: true }).click();
  await article.getByRole("button", { name: "Conectar ao editor" }).click();
  await article
    .getByText("Versões, revisão e publicação", { exact: true })
    .click();
  await article.getByRole("button", { name: "Publicar revisão" }).click();
  await expect(article.getByText(/Publicada: revisão/)).toContainText(
    "Documento FR revisto",
  );
  await wiki.getByLabel("Buscar documentos").fill("Documento FR revisto");
  await wiki.getByRole("button", { name: "Buscar", exact: true }).click();
  await expect(
    wiki.getByRole("button", { name: "Documento FR revisto", exact: true }),
  ).toBeVisible();
});

test("FR-01B keeps the workspace usable in both themes and viewports", async ({
  page,
}) => {
  test.setTimeout(60000);
  const { wiki } = await login(page);
  const theme = page.getByLabel("Tema", { exact: true });
  const chat = page.getByRole("region", { name: "Chat com o conhecimento" });
  await theme.selectOption("dark");
  await login(page);
  await expect(theme).toHaveValue("dark");
  await page.getByRole("button", { name: "Recolher painel" }).click();
  await expect(wiki.getByLabel("Buscar documentos")).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Wiki", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Expandir painel" }).click();
  await page.getByRole("button", { name: "Canais", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Vínculos pessoais" }),
  ).toContainText("Nenhum vínculo registrado.");
  await page.locator("body").press("Alt+Shift+2");
  await expect(chat).toBeVisible();
  // The list may already show an earlier conversation with the same name.
  await chat.getByRole("button", { name: "Nova conversa" }).first().click();
  await expect(chat.getByLabel("Mensagem")).toBeVisible();
  await chat.getByLabel("Mensagem").fill("pergunta sintética de chat");
  await chat.getByRole("button", { name: "Enviar mensagem" }).click();
  await expect(
    chat.getByRole("button", { name: "Editar em novo ramo" }),
  ).toBeVisible();

  for (const [size, width, height] of [
    ["desktop", 1440, 1000],
    ["mobile", 390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const appearance of ["light", "dark"] as const) {
      await theme.selectOption(appearance);
      await expect(page.locator("html")).toHaveAttribute(
        "data-km-theme",
        appearance,
      );
      await expect(page.locator("html")).toHaveCSS(
        "background-color",
        appearance === "dark" ? "rgb(24, 24, 27)" : "rgb(226, 232, 240)",
      );
      await page
        .getByRole("button", { name: "Buscar documentos", exact: true })
        .click();
      await expect(wiki.getByLabel("Buscar documentos")).toBeFocused();
      await wiki.getByLabel("Buscar documentos").fill("Access checklist");
      await wiki.getByRole("button", { name: "Buscar", exact: true }).click();
      await wiki
        .getByRole("button", { name: "Política de acesso", exact: true })
        .click();
      await page.screenshot({
        path: "artifacts/fr-01b/wiki-" + size + "-" + appearance + ".png",
        fullPage: true,
      });
      await page.getByRole("button", { name: "Chat web", exact: true }).click();
      if (size === "mobile")
        await chat.getByRole("button", { name: "Expandir painel" }).click();
      await expect(
        chat.getByRole("complementary", { name: "Histórico de conversas" }),
      ).toBeVisible();
      await chat
        .getByRole("complementary", { name: "Histórico de conversas" })
        .getByRole("list")
        .getByRole("button", { name: "Nova conversa", exact: true })
        .first()
        .click();
      await expect(chat.getByLabel("Mensagem")).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      );
      expect(overflow).toBe(false);
      await page.screenshot({
        path: "artifacts/fr-01b/chat-" + size + "-" + appearance + ".png",
        fullPage: true,
      });
    }
  }
});
