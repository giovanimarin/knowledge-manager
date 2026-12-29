import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";

const fixture = process.env.KM_AUTH_BROWSER_FIXTURE;
const output = "artifacts/fr-01e-v2";
const sizes = [
  ["1440x900", 1440, 900],
  ["1920x1080", 1920, 1080],
  ["mobile", 390, 844],
] as const;

async function capture(page: Page, name: string) {
  for (const [size, width, height] of sizes) {
    await page.setViewportSize({ width, height });
    for (const theme of ["light", "dark"] as const) {
      await page.getByLabel("Tema", { exact: true }).selectOption(theme);
      await expect(page.locator("html")).toHaveAttribute(
        "data-km-theme",
        theme,
      );
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        )
        .toBe(true);
      await page.screenshot({
        path: output + "/" + name + "-" + size + "-" + theme + ".png",
        animations: "disabled",
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test("FR-01E V2 registra Wiki e Chat com dados do Compose", async ({
  browser,
  baseURL,
}) => {
  test.skip(!fixture, "Requer autenticação do laboratório descartável");
  if (!fixture || !baseURL) throw new Error("Fixture ou origem ausente");
  test.setTimeout(180000);
  mkdirSync(output, { recursive: true });
  const { tenant, email, password } = JSON.parse(readFileSync(fixture, "utf8"));
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
    colorScheme: "dark",
    recordVideo: { dir: output + "/video", size: { width: 1440, height: 900 } },
  });
  try {
    const login = await context.request.post("/v1/sessions", {
      headers: { Origin: baseURL, "X-KM-Browser-Session": "1" },
      data: { orgHint: tenant, email, password, keepConnected: true },
    });
    expect(login.ok()).toBe(true);
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const unexpected: string[] = [];
    page.on("pageerror", (error) => unexpected.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error")
        unexpected.push(
          new URL(message.location().url || baseURL).pathname +
            " " +
            message.text(),
        );
    });
    page.on("requestfailed", (request) => {
      const reason = request.failure()?.errorText;
      if (reason !== "net::ERR_ABORTED")
        unexpected.push(
          request.method() +
            " " +
            new URL(request.url()).pathname +
            " " +
            reason,
        );
    });
    page.on("response", (response) => {
      if (response.status() >= 400)
        unexpected.push(
          response.request().method() +
            " " +
            new URL(response.url()).pathname +
            " " +
            response.status(),
        );
    });
    await page.goto("/");
    const navigation = page.getByRole("navigation", {
      name: "Área de trabalho",
    });
    const wiki = page.getByRole("region", { name: "Wiki", exact: true });
    await expect(
      navigation.getByRole("button", { name: "Wiki", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() =>
        page.evaluate(() => document.fonts.check('13px "Inter Variable"')),
      )
      .toBe(true);
    await wiki.getByRole("button", { name: "Favoritos" }).click();
    await expect(wiki.getByText("Nenhum favorito ainda")).toBeVisible();
    await capture(page, "wiki-vazia");
    const rail = wiki.getByRole("separator", { name: "Largura do painel" });
    await rail.focus();
    await page.keyboard.press("ArrowRight");
    await expect(rail).toHaveAttribute("aria-valuenow", "252");
    await page.keyboard.press("ArrowLeft");
    await wiki.getByRole("button", { name: "Novo espaço" }).click();
    await wiki.getByLabel("Nome do espaço").fill("Engenharia");
    await wiki
      .getByRole("button", { name: "Criar espaço", exact: true })
      .click();
    await expect(
      wiki.getByRole("heading", { name: "Engenharia" }),
    ).toBeVisible();

    const documents = [
      [
        "Arquitetura de sistemas",
        "A plataforma mantém dados e permissões separados por organização. A equipe de engenharia revisa as mudanças antes de publicar.",
      ],
      [
        "Documentação técnica",
        "Use a Wiki para registrar decisões, procedimentos e referências de cada serviço.",
      ],
      [
        "Processos e padrões",
        "Revise a política de publicação e registre mudanças na documentação do espaço.",
      ],
    ] as const;
    for (const [title, body] of documents) {
      const action = wiki
        .locator("summary")
        .filter({ hasText: /^Criar documento$/ });
      await action.click();
      const form = action.locator("..");
      await form.getByLabel("Título", { exact: true }).fill(title);
      await form.getByLabel("Conteúdo", { exact: true }).fill(body);
      await form.getByRole("button", { name: "Criar documento" }).click();
      await expect(wiki.getByRole("article")).toContainText(title);
      if ((await form.getAttribute("open")) !== null) await action.click();
    }
    await wiki.getByRole("button", { name: "Engenharia", exact: true }).click();
    await expect(
      wiki.getByRole("button", { name: "Abrir Arquitetura de sistemas" }),
    ).toBeVisible();
    await capture(page, "wiki-biblioteca");
    await wiki
      .getByRole("button", { name: "Abrir Arquitetura de sistemas" })
      .click();
    const article = wiki.getByRole("article");
    await article
      .getByText("Abrir editor colaborativo", { exact: true })
      .click();
    await article.getByRole("button", { name: "Conectar ao editor" }).click();
    await article
      .getByText("Versões, revisão e publicação", { exact: true })
      .click();
    await article.getByRole("button", { name: "Publicar revisão" }).click();
    await expect(article.getByText(/Publicada: revisão/)).toContainText(
      "Arquitetura de sistemas",
    );
    await capture(page, "wiki-editor");
    await article.getByRole("button", { name: "Favoritar documento" }).click();
    await wiki.getByRole("button", { name: "Favoritos" }).click();
    await expect(
      wiki.getByRole("button", { name: "Abrir Arquitetura de sistemas" }),
    ).toBeVisible();
    await navigation.getByRole("button", { name: "Buscar documentos" }).click();
    await expect(wiki.getByLabel("Buscar documentos")).toBeFocused();
    await wiki.getByRole("button", { name: "Todos os espaços" }).click();
    await wiki.getByLabel("Buscar documentos").fill("Arquitetura");
    await wiki.getByRole("button", { name: "Buscar", exact: true }).click();
    await expect(
      wiki.getByRole("button", { name: "Abrir Arquitetura de sistemas" }),
    ).toBeVisible();
    await navigation.getByRole("button", { name: "Chat web" }).click();
    const chat = page.getByRole("region", { name: "Chat com o conhecimento" });
    await expect(chat.getByText("Inicie uma conversa")).toBeVisible();
    await capture(page, "chat-vazio");
    await chat.getByRole("button", { name: "Nova conversa" }).click();
    await chat
      .getByLabel("Mensagem")
      .fill("Como a plataforma organiza as permissões?");
    await chat.getByRole("button", { name: "Enviar mensagem" }).click();
    await expect(
      chat.getByRole("button", { name: "Editar em novo ramo" }),
    ).toBeVisible();
    await expect(
      chat.getByText("Como a plataforma organiza as permissões?"),
    ).toBeVisible();
    const citation = chat
      .getByRole("button", { name: "Abrir citação 1", exact: true })
      .first();
    await expect(citation).toBeVisible();
    await capture(page, "chat-preenchido");
    await citation.click();
    await expect(
      chat.getByRole("complementary", { name: "Fonte verificada" }),
    ).toBeVisible();
    await navigation.getByRole("button", { name: "Página inicial" }).click();
    const home = page.getByRole("region", { name: "Início", exact: true });
    await expect(home.getByRole("heading", { name: /Olá/ })).toBeVisible();
    await expect(
      home.getByRole("button", { name: /Arquitetura de sistemas/ }),
    ).toBeVisible();
    await capture(page, "inicio");
    await home.getByRole("button", { name: /Arquitetura de sistemas/ }).click();
    await expect(wiki.getByRole("article")).toContainText(
      "Arquitetura de sistemas",
    );

    await navigation.getByRole("button", { name: "Conhecimento" }).click();
    const knowledge = page.getByRole("complementary", { name: "Conhecimento" });
    await knowledge
      .getByRole("button", { name: "Lacunas de conhecimento" })
      .click();
    await expect(
      page.getByRole("heading", { name: "Esperando resposta" }),
    ).toBeVisible();
    await knowledge.getByText("Avançado", { exact: true }).click();
    await knowledge
      .getByRole("button", { name: "Embeddings", exact: true })
      .click();
    await expect(page.getByText("Carregando perfis…")).toBeHidden();
    await capture(page, "conhecimento");
    // What is not ready is shown, and cannot be configured.
    await knowledge.getByRole("button", { name: "Modelos de IA" }).click();
    await expect(
      page.getByRole("button", { name: "Configurar OpenAI" }),
    ).toBeDisabled();
    await capture(page, "modelos");
    await knowledge
      .getByRole("button", { name: "Conectores externos" })
      .click();
    await expect(
      page.getByRole("button", { name: "Configurar Notion" }),
    ).toBeDisabled();
    await capture(page, "conectores");
    await navigation.getByRole("button", { name: "Canais" }).click();
    await expect(
      page.getByRole("region", { name: "Vínculos pessoais" }),
    ).toBeVisible();
    await capture(page, "canais");
    await page
      .getByRole("complementary", { name: "Canais" })
      .getByRole("button", { name: "Integrações" })
      .click();
    for (const name of ["WhatsApp", "Microsoft Teams", "Google Chat", "Slack"])
      await expect(
        page.getByRole("button", { name: "Configurar " + name }),
      ).toBeDisabled();
    await capture(page, "integracoes");
    await navigation.getByRole("button", { name: "Administração" }).click();
    const company = page.getByRole("complementary", { name: "Administração" });
    await company.getByRole("button", { name: "Segurança" }).click();
    await expect(
      page.getByRole("heading", { name: "Política de acesso" }),
    ).toBeVisible();
    await capture(page, "administracao");
    await navigation.getByRole("button", { name: "Minha conta" }).click();
    await expect(
      page.getByRole("heading", { name: "Perfil", exact: true }),
    ).toBeVisible();
    await capture(page, "conta");
    await navigation.getByRole("button", { name: "Notificações" }).click();
    await expect(page.getByRole("heading", { name: "Avisos" })).toBeVisible();
    const notifications = page.getByRole("complementary", {
      name: "Notificações",
    });
    await notifications
      .getByRole("button", { name: "Preferências", exact: true })
      .click();
    await page.getByLabel("Frequência", { exact: true }).selectOption("weekly");
    await page.getByRole("button", { name: "Salvar preferência" }).click();
    await expect(page.getByText("Preferência salva.")).toBeVisible();
    await capture(page, "notificacoes");
    await navigation.getByRole("button", { name: "Central de ajuda" }).click();
    const help = page.getByRole("dialog", { name: "Central de ajuda" });
    await help
      .getByRole("textbox", { name: "Buscar na ajuda" })
      .fill("citacoes");
    await expect(help.getByText("Citações", { exact: true })).toBeVisible();
    await help.getByText("Citações", { exact: true }).click();
    await expect(help.getByText(/trecho e a versão/)).toBeVisible();
    await page.screenshot({
      path: output + "/ajuda.png",
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(help).toBeHidden();
    expect(unexpected).toEqual([]);

    await page.route(
      /\/v1\/wiki\/pages$/,
      (route) => route.fulfill({ status: 503 }),
      { times: 1 },
    );
    await navigation.getByRole("button", { name: "Página inicial" }).click();
    await expect(home.getByRole("alert")).toContainText(
      "Alguns dados estão indisponíveis",
    );
    await home.getByRole("button", { name: "Tentar novamente" }).click();
    await expect(
      home.getByRole("button", { name: /Arquitetura de sistemas/ }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});
