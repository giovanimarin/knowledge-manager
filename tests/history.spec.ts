import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

// Runs against an organization with local AI enabled.
// The state file holds disposable credentials {tenant,email,password,totp}.
const fixture = process.env.KM_HISTORY_STATE;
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

test("versões, o que mudou e fontes que discordam aparecem no chat", async ({
  page,
}) => {
  test.skip(!fixture, "Requer uma organização com IA local ligada");
  test.setTimeout(150000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const token = await signIn(page);
  const api = async (method: string, path: string, data?: object) => {
    const response = await page.request.fetch("/v1" + path, {
      method,
      headers: { Authorization: "Bearer " + token },
      ...(data ? { data } : {}),
    });
    expect(response.ok(), method + " " + path).toBe(true);
    return response.json();
  };
  const label = Date.now().toString(36);
  const space = await api("POST", "/wiki/spaces", { title: "Prazos " + label });
  const indexed = (text: string) =>
    expect(async () => {
      const found = await api(
        "GET",
        "/search?" + new URLSearchParams({ q: text, scope: space.id }),
      );
      expect(JSON.stringify(found)).toContain(text);
    }).toPass({ timeout: 60000 });
  const publish = async (id: string) => {
    const { revision } = await api("GET", "/wiki/pages/" + id);
    await api("POST", `/editor/pages/${id}/publication`, {
      expectedRevision: revision,
    });
  };
  const create = async (title: string, content: string) => {
    const { id } = await api("POST", "/wiki/pages", {
      spaceId: space.id,
      title,
      content,
    });
    await publish(id);
    return id as string;
  };
  const policy = "Política de reembolso " + label;
  const manual = "Manual do colaborador " + label;
  const policyId = await create(
    policy,
    "O reembolso de viagem deve ser pedido em até 10 dias corridos.",
  );
  await indexed("10 dias corridos");

  await page
    .getByRole("button", { name: "Chat web", exact: true })
    .first()
    .click();
  const chat = page.getByRole("region", { name: "Chat com o conhecimento" });
  await chat.getByRole("button", { name: "Nova conversa" }).first().click();
  await chat.getByText("Onde procurar").click();
  await chat.getByRole("combobox", { name: "Espaço" }).selectOption(space.id);
  await chat.getByText("Onde procurar").click();
  const turns = chat.getByRole("list", { name: "Mensagens" }).locator("> li");
  const ask = async (question: string, heading: string) => {
    const before = await turns.count();
    await chat.getByLabel("Mensagem").fill(question);
    await chat.getByRole("button", { name: "Enviar mensagem" }).click();
    await expect(turns).toHaveCount(before + 1);
    await expect(
      turns.nth(before).getByRole("heading", { name: heading, exact: true }),
    ).toBeVisible({ timeout: 90000 });
    return turns.nth(before);
  };
  const shots = async (name: string) => {
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        expect(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth <=
              document.documentElement.clientWidth,
          ),
        ).toBe(true);
        await page.screenshot({
          path: `artifacts/fase-4/${name}-${theme}-${width}.png`,
        });
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
  };
  const question = "Em quantos dias devo pedir o reembolso de viagem?";
  await expect(await ask(question, "Resposta")).toContainText("10 dias");

  const { title, revision } = await api("GET", "/wiki/pages/" + policyId);
  await api("PATCH", "/wiki/pages/" + policyId, {
    title,
    revision,
    content: "O reembolso de viagem deve ser pedido em até 15 dias corridos.",
  });
  await publish(policyId);
  await indexed("15 dias corridos");
  // The next question reloads the conversation, and the old answer says so.
  const history = await ask(
    "O que mudou no reembolso de viagem e quando?",
    "O que mudou",
  );
  await expect(history).toContainText("10 dias");
  await expect(history).toContainText("15 dias");
  await expect(history).toContainText(/Em \d{2}\/\d{2}\/\d{4}/);
  const old = turns.first();
  await expect(old).toContainText("Esta fonte mudou");
  await old.getByRole("button", { name: "Ver as duas versões" }).click();
  const comparison = page.getByRole("region", {
    name: "Comparação das versões",
  });
  await expect(comparison.locator("del")).toContainText("10 dias");
  await expect(comparison.locator("ins")).toContainText("15 dias");
  await expect(comparison).toContainText("usada na resposta");
  await shots("versoes");
  await page.getByRole("button", { name: "Fechar painel de ações" }).click();
  await shots("o-que-mudou");

  await create(
    manual,
    "O reembolso de viagem deve ser pedido em até 30 dias corridos.",
  );
  await indexed("30 dias corridos");
  const conflict = await ask(question, "As fontes discordam");
  await expect(conflict).toContainText("15 dias");
  await expect(conflict).toContainText("30 dias");
  const dispute = conflict.getByRole("group", { name: "Fontes em conflito" });
  await expect(dispute).toContainText("publicação mais recente");
  await dispute.scrollIntoViewIfNeeded();
  await shots("conflito");
  await dispute
    .getByRole("listitem")
    .filter({ hasText: policy })
    .getByRole("button", { name: "Este é o vigente" })
    .click();
  await dispute.getByRole("button", { name: "Confirmar" }).click();
  await expect(conflict).toContainText("Este conflito já foi resolvido");
  await expect(conflict).toContainText(`Substituído por “${policy}”`);
  const settled = await ask(question, "Resposta");
  await expect(settled).toContainText("15 dias");
  await expect(settled).not.toContainText("30 dias");

  await conflict
    .getByRole("listitem")
    .filter({ hasText: manual })
    .getByRole("button", { name: "Abrir documento" })
    .click();
  await expect(page.locator(".km-situation")).toContainText(
    `Substituído por “${policy}”`,
  );
  await page
    .getByRole("button", { name: "Histórico e situação de " + manual })
    .click();
  const panel = page.getByRole("dialog");
  await expect(panel).toContainText("Versões publicadas");
  await shots("situacao");
  await panel
    .getByRole("button", { name: "Voltar a usar este documento" })
    .click();
  await expect(panel.locator(".km-document-status")).toHaveText("Vigente");
});
