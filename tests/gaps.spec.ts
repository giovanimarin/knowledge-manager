import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

// Runs against an organization with local AI enabled.
// The state file holds disposable credentials {tenant,email,password,totp}.
const fixture = process.env.KM_GAPS_STATE;
const { URI } = createRequire(join(process.cwd(), "apps/api/package.json"))(
  "otpauth",
);

async function signIn(
  page: Page,
  {
    tenant,
    email,
    password,
    totp,
  }: { tenant: string; email: string; password: string; totp?: string },
) {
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

test("pergunta sem resposta vira conhecimento depois de aprovada", async ({
  page,
  browser,
}) => {
  test.skip(!fixture, "Requer uma organização com IA local ligada");
  test.setTimeout(240000);
  const state = JSON.parse(readFileSync(fixture!, "utf8"));
  await page.setViewportSize({ width: 1440, height: 900 });
  const token = await signIn(page, state);
  const api = async (method: string, path: string, data?: object) => {
    const response = await page.request.fetch("/v1" + path, {
      method,
      headers: { Authorization: "Bearer " + token },
      ...(data ? { data } : {}),
    });
    expect(response.ok(), method + " " + path).toBe(true);
    return response.json();
  };
  await expect(async () => {
    await api("POST", "/mfa/step-up", {
      code: URI.parse(state.totp).generate(),
    });
  }).toPass({ intervals: [10000], timeout: 70000 });
  const label = Date.now().toString(36);
  const space = await api("POST", "/wiki/spaces", {
    title: "Benefícios " + label,
  });
  const role = await api("POST", "/roles", {
    name: "Leitura " + label,
    actions: ["content.read", "knowledge.query"],
  });
  const colleague = async (name: string) => {
    const email = `${name.toLowerCase()}-${label}@example.invalid`;
    const password = randomBytes(18).toString("hex");
    const { proof } = await api("POST", "/members", {
      email,
      name,
      roleId: role.id,
    });
    await page.request.post("/v1/invitations/accept", {
      data: { proof, password },
    });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const view = await context.newPage();
    await signIn(view, { tenant: state.tenant, email, password });
    return view;
  };
  const [first, second] = [
    await colleague("Primeira"),
    await colleague("Segunda"),
  ];
  const shots = async (view: Page, name: string) => {
    for (const theme of ["light", "dark"] as const) {
      await view.emulateMedia({ colorScheme: theme });
      for (const width of [1440, 390]) {
        await view.setViewportSize({ width, height: 900 });
        expect(
          await view.evaluate(
            () =>
              document.documentElement.scrollWidth <=
              document.documentElement.clientWidth,
          ),
        ).toBe(true);
        await view.screenshot({
          path: `artifacts/fase-5/${name}-${theme}-${width}.png`,
        });
      }
    }
    await view.setViewportSize({ width: 1440, height: 900 });
    await view.emulateMedia({ colorScheme: "light" });
  };
  const ask = async (view: Page, question: string, heading: string) => {
    await view
      .getByRole("button", { name: "Chat web", exact: true })
      .first()
      .click();
    const chat = view.getByRole("region", { name: "Chat com o conhecimento" });
    await chat.getByRole("button", { name: "Nova conversa" }).first().click();
    const turns = chat.getByRole("list", { name: "Mensagens" }).locator("> li");
    await expect(turns).toHaveCount(0);
    await chat.getByText("Onde procurar").click();
    await chat.getByRole("combobox", { name: "Espaço" }).selectOption(space.id);
    await chat.getByText("Onde procurar").click();
    await chat.getByLabel("Mensagem").fill(question);
    await chat.getByRole("button", { name: "Enviar mensagem" }).click();
    await expect(
      turns.first().getByRole("heading", { name: heading, exact: true }),
    ).toBeVisible({ timeout: 90000 });
    return turns.first();
  };
  const forward = async (view: Page, question: string, shot?: string) => {
    const turn = await ask(view, question, "Resposta");
    await expect(turn).toContainText("Não encontrei essa informação");
    await turn
      .getByRole("button", { name: "Enviar a quem conhece o assunto" })
      .click();
    const form = view.getByRole("dialog");
    await expect(form.getByLabel("Pergunta")).toHaveValue(question);
    if (shot) await shots(view, shot);
    await form.getByRole("button", { name: "Enviar pergunta" }).click();
    await expect(turn).toContainText("Aguarda a resposta", { timeout: 45000 });
  };
  const questions = async (view: Page) => {
    await view
      .getByRole("navigation", { name: "Área de trabalho" })
      .getByRole("button", { name: "Conhecimento" })
      .click();
    await view.getByRole("button", { name: "Lacunas de conhecimento" }).click();
    return view.locator(".km-questions");
  };

  await forward(first, "Qual é o valor do vale-refeição?", "enviar");
  await forward(second, "Quanto a empresa paga de VR por dia?");

  // Both questions wait together for the person who takes care of the space.
  const waiting = await questions(page);
  const mine = waiting
    .locator("li.km-question")
    .filter({ hasText: "Benefícios " + label });
  await expect(mine).toHaveCount(1);
  await expect(mine).toContainText("2 pessoas");
  await mine.getByText("2 perguntas parecidas").click();
  await expect(mine).toContainText("Quanto a empresa paga de VR por dia?");
  await shots(page, "fila");
  await mine.getByRole("button", { name: "Responder" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Título do documento").fill("Valor do vale-refeição");
  await form
    .getByLabel("Resposta", { exact: true })
    .fill("O vale-refeição é de R$ 37 por dia útil trabalhado.");
  await form.getByRole("button", { name: "Salvar rascunho" }).click();
  await expect(mine).toContainText("Aguarda aprovação");
  await shots(page, "aprovar");
  const sent = await questions(first);
  await expect(sent).toContainText("Aguarda a resposta");
  await expect(sent).not.toContainText("R$ 37");

  await mine.getByRole("button", { name: "Aprovar e publicar" }).click();
  await expect(waiting).toContainText("Resposta publicada");
  await expect(mine).toHaveCount(0);
  await expect(async () => {
    const found = await api(
      "GET",
      "/search?" + new URLSearchParams({ q: "vale-refeição", scope: space.id }),
    );
    expect(JSON.stringify(found)).toContain("R$ 37");
  }).toPass({ timeout: 60000 });

  await first.getByRole("button", { name: "Notificações" }).click();
  await expect(
    first.getByText("Uma pergunta que você enviou foi respondida"),
  ).toBeVisible();
  await first.getByRole("button", { name: "Abrir perguntas" }).click();
  await expect(first.locator(".km-questions")).toContainText("Respondida");
  await shots(first, "enviadas");
  const answered = await ask(
    second,
    "Quanto a empresa paga de VR por dia?",
    "Resposta",
  );
  await expect(answered).toContainText("37");
  await expect(
    answered.getByRole("region", { name: "Fontes da resposta" }),
  ).toContainText("Valor do vale-refeição");
  await shots(second, "respondida");
});
