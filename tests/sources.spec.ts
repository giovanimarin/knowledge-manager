import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

// Runs against an organization with local AI and connected sources enabled.
// The state file holds disposable credentials {tenant,email,password,totp}.
const fixture = process.env.KM_SOURCES_STATE;
const { URI } = createRequire(join(process.cwd(), "apps/api/package.json"))(
  "otpauth",
);

async function signIn(page: Page) {
  const { tenant, email, password, totp } = JSON.parse(
    readFileSync(fixture!, "utf8"),
  );
  await page.goto("/?organizacao=" + tenant);
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  const signed = page.waitForResponse(
    (response) => response.url().endsWith("/v1/sessions") && response.ok(),
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  let { accessToken } = await (await signed).json();
  if (!accessToken) {
    // Each code is accepted once.
    await expect(async () => {
      await page
        .getByLabel("Código de verificação")
        .fill(URI.parse(totp).generate());
      const confirmed = page.waitForResponse((response) =>
        response.url().endsWith("/v1/mfa/challenge"),
      );
      await page.getByRole("button", { name: "Confirmar acesso" }).click();
      const response = await confirmed;
      expect(response.ok()).toBe(true);
      accessToken = (await response.json()).accessToken;
    }).toPass({ intervals: [10000], timeout: 70000 });
  }
  return accessToken as string;
}

async function ask(page: Page, space: string, question: string) {
  const chat = page.getByRole("region", { name: "Chat com o conhecimento" });
  await chat.getByRole("button", { name: "Nova conversa" }).first().click();
  await chat.getByText("Onde procurar").click();
  await chat
    .getByRole("combobox", { name: "Espaço" })
    .selectOption({ label: space });
  await chat.getByText("Onde procurar").click();
  await chat.getByLabel("Mensagem").fill(question);
  await chat.getByRole("button", { name: "Enviar mensagem" }).click();
  const sources = chat.getByRole("region", { name: "Fontes da resposta" });
  await expect(sources).toBeVisible({ timeout: 90000 });
  return sources;
}

test("arquivo e repositório respondem no chat sem ninguém abrir a wiki", async ({
  page,
}, info) => {
  test.skip(!fixture, "Requer IA local e fontes conectadas ligadas");
  test.setTimeout(240000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const token = await signIn(page);
  const space = "Tela de fontes " + Date.now().toString(36);
  const created = await page.request.post("/v1/wiki/spaces", {
    headers: { Authorization: "Bearer " + token },
    data: { title: space },
  });
  expect(created.ok()).toBe(true);
  const shot = (name: string) =>
    page.screenshot({
      path: info.outputPath(name + ".png"),
      animations: "disabled",
    });

  await page
    .getByRole("button", { name: "Página inicial", exact: true })
    .click();
  await page.getByRole("button", { name: "Adicionar conhecimento" }).click();
  const drawer = page.getByRole("dialog", { name: "Adicionar conhecimento" });
  await expect(
    drawer.getByRole("button", { name: /Escrever na Wiki/ }),
  ).toBeVisible();
  await shot("tres-caminhos");

  await drawer.getByRole("button", { name: /Enviar arquivo/ }).click();
  await drawer.getByLabel("Espaço").selectOption({ label: space });
  await drawer.locator('input[type="file"]').setInputFiles([
    {
      name: "oficina.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(
        "A oficina de cerâmica aceita sete participantes por turma.",
      ),
    },
    {
      name: "programa.exe",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("MZ"),
    },
  ]);
  await drawer.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(drawer.getByRole("status")).toContainText("Arquivo recebido");
  await expect(drawer.getByRole("alert")).toContainText(
    "programa.exe: este tipo de arquivo não é aceito",
  );

  await drawer.getByRole("button", { name: "Voltar às opções" }).click();
  await drawer.getByRole("button", { name: /Conectar uma fonte/ }).click();
  await drawer
    .getByLabel("Repositório", { exact: true })
    .fill("https://github.com/pgvector/pgvector");
  await drawer.getByLabel("Espaço").selectOption({ label: space });
  await shot("conectar");
  await drawer.getByRole("button", { name: "Conectar", exact: true }).click();
  const connected = drawer.getByText("Fonte conectada.");
  const code = page.getByLabel("Código do aplicativo autenticador");
  await expect(connected.or(code)).toBeVisible();
  if (await code.isVisible())
    await expect(async () => {
      const { totp } = JSON.parse(readFileSync(fixture!, "utf8"));
      await code.fill(URI.parse(totp).generate());
      await page
        .getByRole("button", { name: "Confirmar", exact: true })
        .click();
      await expect(connected).toBeVisible({ timeout: 3000 });
    }).toPass({ intervals: [10000], timeout: 70000 });
  await page.getByRole("button", { name: "Fechar painel de ações" }).click();

  const cards = page
    .getByRole("list", { name: "Fontes de conhecimento" })
    .getByRole("listitem")
    .filter({ hasText: "Espaço " + space });
  await expect(cards).toHaveCount(2);
  for (const card of await cards.all())
    await expect(card.getByText("Disponível", { exact: true })).toBeVisible({
      timeout: 60000,
    });
  const repository = cards.filter({ hasText: "pgvector/pgvector" });
  await repository.getByRole("button", { name: "Ver arquivos" }).click();
  await expect(
    repository.getByRole("link", { name: "Abrir original" }).first(),
  ).toHaveAttribute(
    "href",
    /^https:\/\/github\.com\/pgvector\/pgvector\/blob\/[0-9a-f]{40}\//,
  );
  await shot("fontes");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
  await shot("fontes-celular");
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1440, height: 900 });

  await page
    .getByRole("button", { name: "Chat web", exact: true })
    .first()
    .click();
  const file = await ask(
    page,
    space,
    "Quantos participantes a oficina de cerâmica aceita por turma?",
  );
  await expect(file).toContainText("oficina.txt");
  await expect(file).toContainText("Arquivo enviado");
  const download = page.waitForEvent("download");
  await file.getByRole("button", { name: "Baixar original" }).click();
  expect((await download).suggestedFilename()).toBe("oficina.txt");
  const code2 = await ask(
    page,
    space,
    "Quais tipos de índice o pgvector oferece para busca aproximada?",
  );
  await expect(code2).toContainText("GitHub: pgvector/pgvector");
  await expect(
    code2.getByRole("link", { name: "Abrir original" }).first(),
  ).toHaveAttribute("href", /github\.com\/pgvector\/pgvector\/blob/);
  await shot("resposta");
  expect(errors).toEqual([]);
});

test("a pasta do Google Drive é conectada com endereço e chave", async ({
  page,
}, info) => {
  test.skip(!fixture, "Requer fontes conectadas ligadas");
  test.setTimeout(120000);
  await signIn(page);
  await page
    .getByRole("button", { name: "Página inicial", exact: true })
    .click();
  await page.getByRole("button", { name: "Adicionar conhecimento" }).click();
  const drawer = page.getByRole("dialog", { name: "Adicionar conhecimento" });
  await drawer.getByRole("button", { name: /Conectar uma fonte/ }).click();
  await drawer.getByLabel("Google Drive", { exact: true }).check();
  await expect(drawer.getByLabel(/^Pasta/)).toHaveCount(0);
  await expect(drawer.getByLabel(/^Chave da conta/)).toHaveAttribute(
    "required",
  );
  await drawer
    .getByLabel(/^Endereço da pasta/)
    .fill("https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp");
  await drawer.getByLabel(/^Chave da conta/).fill("não é uma chave");
  for (const [width, name] of [
    [1440, "drive"],
    [390, "drive-celular"],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({
      path: info.outputPath(name + ".png"),
      animations: "disabled",
    });
  }
  await drawer.getByRole("button", { name: "Conectar", exact: true }).click();
  await expect(drawer.getByRole("alert")).toContainText(
    "Confira o endereço e a chave",
  );
});
