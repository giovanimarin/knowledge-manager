import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

// Runs against an organization with local AI enabled. The state file is the one
// written by scripts/answer-evaluation.mjs and holds disposable credentials.
const fixture = process.env.KM_CHAT_ANSWER_STATE;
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

test("resposta escrita com fonte ao lado, avaliação e aviso de mudança", async ({
  page,
}) => {
  test.skip(!fixture, "Requer uma organização com IA local ligada");
  test.setTimeout(420000);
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
  const space = await api("POST", "/wiki/spaces", { title: "Tela " + label });
  const title = "Regras da oficina " + label;
  const { id } = await api("POST", "/wiki/pages", {
    spaceId: space.id,
    title,
    content: "A oficina aceita sete participantes por turma.",
  });
  const publish = async () => {
    const { revision } = await api("GET", "/wiki/pages/" + id);
    await api("POST", "/editor/pages/" + id + "/publication", {
      expectedRevision: revision,
    });
  };
  await publish();
  await expect(async () => {
    const found = await api(
      "GET",
      "/search?" + new URLSearchParams({ q: "oficina", scope: space.id }),
    );
    expect(JSON.stringify(found)).toContain("sete participantes");
  }).toPass({ timeout: 60000 });

  await page
    .getByRole("button", { name: "Chat web", exact: true })
    .first()
    .click();
  const chat = page.getByRole("region", { name: "Chat com o conhecimento" });
  // The list may already show an earlier conversation with the same name.
  await chat.getByRole("button", { name: "Nova conversa" }).first().click();
  // The question reads only the space created by this run.
  await chat.getByText("Onde procurar").click();
  await chat.getByRole("combobox", { name: "Espaço" }).selectOption(space.id);
  await chat.getByText("Onde procurar").click();
  await chat
    .getByLabel("Mensagem")
    .fill("Quantos participantes a oficina aceita por turma?");
  await chat.getByRole("button", { name: "Enviar mensagem" }).click();
  await expect(chat.getByText(/Pode levar até um minuto/)).toBeVisible();
  const sources = chat.getByRole("region", { name: "Fontes da resposta" });
  await expect(sources).toBeVisible({ timeout: 150000 });
  await expect(sources).toContainText(title);
  await expect(sources).toContainText(/Versão \d+, publicada em \d{2}\/\d{2}/);
  await expect(sources.locator("blockquote")).toContainText(
    "sete participantes",
  );
  const written = await chat.locator(".chat-answer > div").boundingBox();
  const beside = await sources.boundingBox();
  expect(beside!.x).toBeGreaterThanOrEqual(written!.x + written!.width);

  await chat.getByRole("button", { name: "Abrir citação 1" }).click();
  await expect(
    chat.getByRole("complementary", { name: "Fonte verificada" }),
  ).toContainText("sete participantes");
  await expect(
    chat.getByRole("complementary", { name: "Fonte verificada" }),
  ).toBeFocused();
  await chat.getByRole("button", { name: "Fechar fonte" }).click();
  await expect(
    chat.getByRole("button", { name: "Abrir citação 1" }),
  ).toBeFocused();
  await chat.getByRole("button", { name: "Útil", exact: true }).click();
  await expect(
    chat.getByRole("button", { name: "Útil", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await sources.scrollIntoViewIfNeeded();
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: `artifacts/fase-1/resposta-${theme}-${width}.png`,
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  await chat.getByLabel("Mensagem").fill("Qual é o telefone da portaria?");
  await chat.getByRole("button", { name: "Enviar mensagem" }).click();
  await expect(chat.getByText(/Não encontrei essa informação/)).toBeVisible({
    timeout: 150000,
  });
  const refused = chat.getByRole("group", { name: "Avaliar resposta" }).last();
  await refused.getByRole("button", { name: "Pouco útil" }).click();
  await expect(
    refused.getByRole("button", { name: "Pouco útil" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: "artifacts/fase-1/recusa.png" });

  const { revision } = await api("GET", "/wiki/pages/" + id);
  await api("PATCH", "/wiki/pages/" + id, {
    revision,
    content: "A oficina aceita nove participantes por turma.",
  });
  await publish();
  await page
    .getByRole("button", { name: "Página inicial", exact: true })
    .first()
    .click();
  await page
    .getByRole("button", { name: "Chat web", exact: true })
    .first()
    .click();
  await chat
    .getByRole("complementary", { name: "Histórico de conversas" })
    .getByRole("listitem")
    .first()
    .getByRole("button")
    .first()
    .click();
  await expect(sources.getByText("Esta fonte mudou")).toBeVisible();
  await expect(sources.locator("blockquote")).toContainText(
    "sete participantes",
  );
  await page.screenshot({ path: "artifacts/fase-1/fonte-mudou.png" });
  await sources.getByRole("button", { name: "Abrir versão atual" }).click();
  await expect(page.getByText("nove participantes").first()).toBeVisible();
});
