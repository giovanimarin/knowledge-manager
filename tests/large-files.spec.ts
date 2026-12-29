import { expect, test, type Page } from "@playwright/test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { manyPages } from "../scripts/sample-files.mjs";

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
  if (!accessToken)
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
  return accessToken as string;
}

test("um arquivo grande continua o envio e mostra cada etapa até entrar na base", async ({
  page,
}, info) => {
  test.skip(!fixture, "Requer IA local e fontes conectadas ligadas");
  test.setTimeout(240000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const token = await signIn(page);
  const headers = { Authorization: "Bearer " + token };
  const title = "Arquivos grandes " + Date.now().toString(36);
  const created = await page.request.post("/v1/wiki/spaces", {
    headers,
    data: { title },
  });
  const space = (await created.json()).id;
  const path = info.outputPath("acervo.pdf");
  // Text the base already knows skips the preparation this test follows.
  const sentence = `${title}: o regulamento descreve as regras de uso das salas.`;
  writeFileSync(
    path,
    manyPages(
      60,
      (number) =>
        number === 7
          ? ""
          : Array.from(
              { length: 12 },
              (_, line) => `${number}.${line} ${sentence}`,
            ).join("\n"),
      900000,
    ),
  );
  const { size, mtimeMs } = statSync(path);
  const shot = async (name: string) => {
    for (const scheme of ["light", "dark"] as const)
      for (const width of [1440, 390]) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height: 900 });
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                document.documentElement.scrollWidth -
                document.documentElement.clientWidth,
            ),
          )
          .toBeLessThanOrEqual(0);
        await page.screenshot({
          path: info.outputPath(`${name}-${scheme}-${width}.png`),
          animations: "disabled",
        });
      }
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1440, height: 900 });
  };

  // The first part arrived in another moment.
  const begun = await page.request.post("/v1/sources/uploads", {
    headers,
    data: { space, name: "acervo.pdf", size, modified: Math.floor(mtimeMs) },
  });
  const { id } = await begun.json();
  const first = await page.request.post(
    `/v1/sources/uploads/${id}/parts?at=0`,
    {
      headers: { ...headers, "Content-Type": "application/octet-stream" },
      data: readFileSync(path).subarray(0, 8 * 1024 * 1024),
    },
  );
  expect(first.ok()).toBe(true);

  const home = async () => {
    await page
      .getByRole("button", { name: "Página inicial", exact: true })
      .click();
    await page.getByRole("button", { name: "Abrir conhecimento" }).click();
  };
  const leaveAndReturn = async () => {
    await page
      .getByRole("button", { name: "Chat web", exact: true })
      .first()
      .click();
    await home();
  };
  await home();
  const interrupted = page.getByRole("region", {
    name: "Envios interrompidos",
  });
  await expect(interrupted).toContainText("acervo.pdf");
  await shot("interrompido");

  const starts: string[] = [];
  page.on("request", (request) => {
    const at = /parts\?at=(\d+)/.exec(request.url())?.[1];
    if (at) starts.push(at);
  });
  // Slow enough to change screens before the end.
  await page.route("**/parts?at=*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.continue();
  });
  await page.getByRole("button", { name: "Adicionar conhecimento" }).click();
  const drawer = page.getByRole("dialog", { name: "Adicionar conhecimento" });
  await drawer.getByRole("button", { name: /Enviar arquivo/ }).click();
  await drawer.getByLabel("Espaço").selectOption({ label: title });
  await drawer.locator('input[type="file"]').setInputFiles(path);
  await drawer.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(drawer.getByRole("status")).toContainText("Enviando");
  await page.getByRole("button", { name: "Fechar painel de ações" }).click();
  await leaveAndReturn();
  await expect(page.getByRole("list", { name: "Envios" })).toContainText(
    "Enviando",
  );
  await shot("enviando");

  const card = page
    .getByRole("list", { name: "Fontes de conhecimento" })
    .getByRole("listitem")
    .filter({ hasText: "Espaço " + title });
  await card.getByRole("button", { name: "Ver arquivos" }).click({
    timeout: 60000,
  });
  // It went on from what the server had, instead of starting again.
  expect(starts[0]).toBe(String(8 * 1024 * 1024));
  await expect(card).toContainText("Entrando na base", { timeout: 60000 });
  await expect(card).toContainText("Lido: 60 páginas, 1 sem texto");
  await expect(card).toContainText("Verificado pelo antivírus");
  await expect(card).toContainText("Disponível em parte", { timeout: 60000 });
  await shot("preparando");
  await expect(
    card.getByText("Disponível", { exact: true }).first(),
  ).toBeVisible({ timeout: 120000 });
  await card.getByText("O que foi feito").click();
  await expect(card).toContainText("Disponível na base desde");
  await shot("pronto");
  const download = page.waitForEvent("download");
  await card.getByRole("button", { name: "Baixar original" }).click();
  const saved = await (await download).path();
  expect(readFileSync(saved).equals(readFileSync(path))).toBe(true);
  expect(errors).toEqual([]);
});

test("a página recomeça quando outra aba entrou com outra pessoa", async ({
  page,
}) => {
  test.skip(!fixture, "Requer IA local e fontes conectadas ligadas");
  test.setTimeout(120000);
  const home = page.getByRole("button", {
    name: "Página inicial",
    exact: true,
  });
  // Only the local mode renews sessions in the page, so the test imitates it.
  // The renewal comes one minute before the end, here right after signing in.
  await page.route("**/access-context", (route) =>
    route.fulfill({ json: { defaultWorkspace: true, localAuth: true } }),
  );
  let session = {};
  for (const path of ["**/v1/sessions", "**/v1/mfa/challenge"])
    await page.route(path, async (route) => {
      const headers = { ...route.request().headers() };
      delete headers["x-km-browser-session"];
      const data = route.request().postDataJSON();
      delete data.keepConnected;
      const response = await route.fetch({ headers, postData: data });
      const body = await response.json();
      if (body.accessToken) session = body;
      await route.fulfill({
        response,
        json: body.accessToken ? { ...body, expiresIn: 65 } : body,
      });
    });
  await page.route("**/v1/sessions/refresh", (route) =>
    route.fulfill({ json: session }),
  );
  await signIn(page);
  await expect(home).toBeVisible();
  let answers = 0;
  await page.route("**/v1/me", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (!answers++) body.id = "00000000-0000-4000-8000-000000000000";
    await route.fulfill({ response, json: body });
  });
  await page.evaluate(() => Object.assign(window, { earlier: true }));
  await expect
    .poll(() => page.evaluate(() => "earlier" in window), { timeout: 20000 })
    .toBe(false);
  await expect(page.getByLabel("Senha", { exact: true })).toBeVisible();
});

test("o acesso se renova só enquanto um arquivo é enviado", async ({
  page,
}, info) => {
  test.skip(!fixture, "Requer IA local e fontes conectadas ligadas");
  test.setTimeout(180000);
  // The renewal comes two minutes before the end, here 5 seconds later.
  for (const path of [
    "**/v1/sessions",
    "**/v1/mfa/challenge",
    "**/v1/sessions/refresh",
  ])
    await page.route(path, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({
        response,
        json: body.accessToken ? { ...body, expiresIn: 125 } : body,
      });
    });
  const renewals: number[] = [];
  page.on("response", (response) => {
    if (response.url().endsWith("/v1/sessions/refresh"))
      renewals.push(response.status());
  });
  const token = await signIn(page);
  const title = "Arquivos grandes " + Date.now().toString(36);
  const created = await page.request.post("/v1/wiki/spaces", {
    headers: { Authorization: "Bearer " + token },
    data: { title },
  });
  expect(created.ok()).toBe(true);
  const path = info.outputPath("envio.txt");
  writeFileSync(path, `${title}\n`.repeat(1600000));
  await page
    .getByRole("button", { name: "Página inicial", exact: true })
    .click();
  await page.waitForTimeout(8000);
  expect(renewals).toEqual([]);

  const used = new Set<string>();
  await page.route("**/parts?at=*", async (route) => {
    used.add(route.request().headers().authorization!);
    await new Promise((resolve) => setTimeout(resolve, 800));
    await route.continue();
  });
  await page.getByRole("button", { name: "Abrir conhecimento" }).click();
  await page.getByRole("button", { name: "Adicionar conhecimento" }).click();
  const drawer = page.getByRole("dialog", { name: "Adicionar conhecimento" });
  await drawer.getByRole("button", { name: /Enviar arquivo/ }).click();
  await drawer.getByLabel("Espaço").selectOption({ label: title });
  await drawer.locator('input[type="file"]').setInputFiles(path);
  await drawer.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(drawer.getByRole("status")).toContainText("Arquivo recebido", {
    timeout: 90000,
  });
  expect(renewals.length).toBeGreaterThan(0);
  expect(renewals.every((status) => status < 300)).toBe(true);
  expect(used.size).toBeGreaterThan(1);
  // Nothing renews after the end, and the last access still works.
  await page.waitForTimeout(1000);
  const total = renewals.length;
  await page.waitForTimeout(8000);
  expect(renewals.length).toBe(total);
  await page.getByRole("button", { name: "Fechar painel de ações" }).click();
  await expect(
    page
      .getByRole("list", { name: "Fontes de conhecimento" })
      .getByRole("listitem")
      .filter({ hasText: "Espaço " + title }),
  ).toBeVisible({ timeout: 30000 });
});
