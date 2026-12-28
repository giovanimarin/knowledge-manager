import {
  expect,
  test,
  type Browser,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

// From the invitation to the first answer with a source, without help.
// Runs against a new, empty organization with local AI enabled. The state file holds
// disposable credentials {tenant,email,password,totp} of its administrator.
const fixture = process.env.KM_ENTRY_STATE;
const { URI } = createRequire(join(process.cwd(), "apps/api/package.json"))(
  "otpauth",
);
const state = () => JSON.parse(readFileSync(fixture!, "utf8"));
const stamp = Date.now().toString(36);
const question = "Em que dia a horta comunitária faz o mutirão de plantio?";
const refusals = { step: 0 };
test.use({ actionTimeout: 15000 });

async function shot(page: Page, info: TestInfo, name: string) {
  for (const [width, suffix] of [
    [1440, ""],
    [390, "-celular"],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({
      path: info.outputPath(name + suffix + ".png"),
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

// Each code is accepted once, so a second use waits for the next one.
async function typeCode(page: Page, field: string, button: string) {
  await expect(async () => {
    const input = page.getByLabel(field);
    if (await input.isVisible()) {
      await input.fill(URI.parse(state().totp).generate());
      await page.getByRole("button", { name: button, exact: true }).click();
    }
    await expect(input).toBeHidden({ timeout: 2500 });
  }).toPass({ intervals: [8000], timeout: 70000 });
}

async function enterAdmin(page: Page) {
  const { tenant, email, password } = state();
  await page.goto("/?organizacao=" + tenant);
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  const signed = page.waitForResponse(
    (response) =>
      /\/v1\/(sessions|mfa\/challenge)$/.test(response.url()) &&
      response.ok() &&
      response.text().then((text) => text.includes("accessToken")),
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  const code = page.getByLabel("Código de verificação");
  const inside = page.getByRole("button", { name: "Página inicial" });
  await expect(code.or(inside)).toBeVisible();
  if (await code.isVisible())
    await typeCode(page, "Código de verificação", "Confirmar acesso");
  return (await (await signed).json()).accessToken as string;
}

async function invite(page: Page, name: string, email: string) {
  await page.getByRole("button", { name: "Convidar pessoa" }).click();
  const drawer = page.getByRole("dialog", { name: "Convidar pessoa" });
  await drawer.getByLabel("Nome").fill(name);
  await drawer.getByLabel("E-mail").fill(email);
  await expect(drawer.getByLabel(/^O que a pessoa poderá fazer/)).toContainText(
    "Leitor",
  );
  await drawer.getByRole("button", { name: "Criar convite" }).click();
  const link = drawer.getByLabel("Link para " + name);
  const confirm = page.getByRole("dialog", { name: "Confirme que é você" });
  await expect(link.or(confirm)).toBeVisible();
  if (await confirm.isVisible()) {
    refusals.step++;
    await typeCode(page, "Código do aplicativo autenticador", "Confirmar");
  }
  await expect(link).toHaveValue(/#convite=/);
  return { drawer, link: await link.inputValue() };
}

async function accept(browser: Browser, link: string) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await page.goto(link);
  await expect(page.getByText("Crie uma senha para entrar")).toBeVisible();
  return page;
}

async function ask(page: Page) {
  await page.getByRole("button", { name: "Fazer uma pergunta" }).click();
  await page.getByLabel("Mensagem").fill(question);
  await page.getByRole("button", { name: "Enviar mensagem" }).click();
}

test("do convite à primeira resposta com fonte, sem ajuda", async ({
  page,
  browser,
}, info) => {
  test.skip(!fixture, "Requer uma organização com IA local ligada");
  test.setTimeout(240000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const token = await enterAdmin(page);
  // The confirmation given at sign-in would hide the question for the code.
  await page.route("**/v1/members", async (route) => {
    if (route.request().method() !== "POST" || refusals.step)
      return route.fallback();
    return route.fulfill({
      status: 403,
      contentType: "application/problem+json",
      body: JSON.stringify({ status: 403, code: "step_up_required" }),
    });
  });
  const space = "Horta " + stamp;
  const headers = { Authorization: "Bearer " + token };
  const created = await page.request.post("/v1/wiki/spaces", {
    headers,
    data: { title: space },
  });
  expect(created.ok()).toBe(true);
  const { id: spaceId } = await created.json();
  const document = await page.request.post("/v1/wiki/pages", {
    headers,
    data: {
      title: "Calendário da horta",
      content:
        "A horta comunitária faz o mutirão de plantio no segundo sábado de cada mês.",
      spaceId,
    },
  });
  expect(document.ok()).toBe(true);
  const { id: pageId } = await document.json();

  await page.getByRole("button", { name: "Página inicial" }).click();
  const steps = page.getByRole("region", { name: "Primeiros passos" });
  await expect(steps.getByText("Convidar alguém")).toBeVisible();
  await shot(page, info, "primeiros-passos");

  await page
    .getByRole("button", { name: /Calendário da horta/ })
    .first()
    .click();
  const publication = page.getByRole("group", { name: "Publicação" });
  await expect(publication).toContainText("Rascunho");
  await shot(page, info, "rascunho");
  await publication.getByRole("button", { name: "Publicar" }).click();
  await expect(publication).toContainText("O Chat já pode responder");

  await page.getByRole("button", { name: "Página inicial" }).click();
  await steps.getByRole("button", { name: "Começar: Convidar alguém" }).click();
  const reader = await invite(
    page,
    "Pessoa Leitora",
    `leitora-${stamp}@example.invalid`,
  );
  expect(refusals.step).toBe(1);
  await shot(page, info, "convite");
  await reader.drawer
    .getByRole("button", { name: "Fechar painel de ações" })
    .click();
  await page
    .getByRole("button", { name: "Reenviar convite de Pessoa Leitora" })
    .click();
  const resent = page.getByLabel("Link para Pessoa Leitora");
  await expect(resent).toHaveValue(/#convite=/);
  const link = await resent.inputValue();
  expect(link).not.toBe(reader.link);
  await shot(page, info, "convites-enviados");

  const old = await browser.newPage();
  await old.goto(reader.link);
  await expect(old.getByRole("alert")).toContainText("Peça um novo link");
  await old.close();

  const person = await accept(browser, link);
  await shot(person, info, "aceite");
  await person.getByLabel("Crie uma senha").fill("uma-senha-de-ensaio-longa");
  const readerSession = person.waitForResponse("**/v1/sessions");
  await person.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(person.getByText("Olá, Pessoa")).toBeVisible();
  await expect(
    person.getByRole("region", { name: "Primeiros passos" }),
  ).toBeVisible();
  await expect(
    person.getByRole("button", { name: "Adicionar conhecimento" }),
  ).toHaveCount(0);
  await shot(person, info, "chegada");
  // The published document reaches the search a few seconds later.
  await person.waitForTimeout(8000);
  await person
    .getByRole("button", { name: "Começar: Fazer uma pergunta" })
    .click();
  await ask(person);
  const sources = person.getByRole("region", { name: "Fontes da resposta" });
  await expect(sources).toContainText("Calendário da horta", {
    timeout: 90000,
  });
  await expect(person.getByText(/segundo sábado/).first()).toBeVisible();
  await shot(person, info, "primeira-resposta");

  const publicationState = (token: string) =>
    page.request.get(`/v1/editor/pages/${pageId}/publication/state`, {
      headers: { Authorization: "Bearer " + token },
    });
  const readerToken = (await (await readerSession).json()).accessToken;
  expect(await (await publicationState(readerToken)).json()).toMatchObject({
    published: 1,
    mayPublish: false,
  });

  // A colleague in the same organization, without access to that space.
  const colleague = await invite(
    page,
    "Colega Externa",
    `colega-${stamp}@example.invalid`,
  );
  const other = await accept(browser, colleague.link);
  await other.getByLabel("Crie uma senha").fill("outra-senha-de-ensaio-longa");
  const accepted = other.waitForResponse("**/v1/invitations/accept");
  const otherSession = other.waitForResponse("**/v1/sessions");
  await other.getByRole("button", { name: "Entrar", exact: true }).click();
  const { id: memberId } = await (await accepted).json();
  await expect(other.getByText("Olá, Colega")).toBeVisible();
  const roles = await (await page.request.get("/v1/roles", { headers })).json();
  const denied = await page.request.post("/v1/grants", {
    headers,
    data: {
      memberId,
      roleId: roles.find((role: { name: string }) => role.name === "Leitor").id,
      resourceId: spaceId,
      effect: "deny",
    },
  });
  expect(denied.ok()).toBe(true);
  const otherToken = (await (await otherSession).json()).accessToken;
  expect((await publicationState(otherToken)).status()).toBe(404);
  await other.getByRole("button", { name: "Explorar Wiki" }).click();
  await other.getByRole("button", { name: "Página inicial" }).click();
  await expect(other.getByText("Documentos atualizados")).toBeVisible();
  await expect(other.getByText("Calendário da horta")).toHaveCount(0);
  await other
    .getByRole("button", { name: "Abrir Chat", exact: true })
    .first()
    .click();
  await ask(other);
  await expect(
    other.getByText("Não encontrei essa informação nos documentos"),
  ).toBeVisible({ timeout: 90000 });
  await expect(other.getByText(/segundo sábado/)).toHaveCount(0);
  await expect(other.getByText("Calendário da horta")).toHaveCount(0);
  await shot(other, info, "colega-sem-acesso");

  // The console names people, roles and events in plain words.
  const menu = page.getByRole("complementary", { name: "Administração" });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Fechar painel de ações" })
    .click();
  await menu.getByRole("button", { name: "Auditoria" }).click();
  await page.getByRole("button", { name: "Consultar eventos" }).click();
  await expect(
    page.getByRole("row", { name: /Convite aceito.*Pessoa Leitora/ }),
  ).toBeVisible();
  await expect(page.getByRole("table").getByText(/identity\./)).toHaveCount(0);
  await shot(page, info, "auditoria");
  await page.getByRole("button", { name: "Página inicial" }).click();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Administração" })
    .click();
  await menu.getByRole("button", { name: "Colaboradores" }).click();
  await expect(
    page.getByRole("row", { name: /Pessoa Leitora.*Leitor.*Ativo/ }),
  ).toBeVisible();
  await shot(page, info, "pessoas");
});
