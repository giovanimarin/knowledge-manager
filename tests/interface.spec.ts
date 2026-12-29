import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

// Runs inside scripts/interface-smoke.sh, with disposable credentials.
const fixture = process.env.KM_FIXTURE;
const { URI } = createRequire(join(process.cwd(), "apps/api/package.json"))(
  "otpauth",
);

async function signIn(page: Page, who: "operator" | "a", address = "") {
  const { tenant, email, password, uri } = JSON.parse(
    readFileSync(fixture!, "utf8"),
  )[who];
  await page.goto(`/?organizacao=${tenant}${address}`);
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  // Each code is accepted once.
  await expect(async () => {
    await page
      .getByLabel("Código de verificação")
      .fill(URI.parse(uri).generate());
    await page.getByRole("button", { name: "Confirmar acesso" }).click();
    await expect(
      page.getByRole("button", { name: "Página inicial", exact: true }),
    ).toBeVisible({ timeout: 5000 });
  }).toPass({ intervals: [8000], timeout: 70000 });
}

async function capture(page: Page, name: string) {
  for (const colorScheme of ["light", "dark"] as const)
    for (const width of [1440, 390]) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 900 });
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        )
        .toBe(true);
      await page.screenshot({
        path: `test-results/interface/${name}-${colorScheme}-${width}.png`,
        animations: "disabled",
        fullPage: true,
      });
    }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1440, height: 900 });
}

test("o operador liga e desliga a IA de uma empresa pela tela", async ({
  page,
}) => {
  test.skip(!fixture, "Requer a instalação descartável da interface");
  test.setTimeout(180000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => void dialog.accept());
  await signIn(page, "operator", "&plataforma=1");
  await expect(page.getByText("O Ollama está respondendo.")).toBeVisible();
  const company = page.getByRole("group", { name: "IA local de Primeira" });
  await expect(company.getByRole("status")).toHaveText("Desligada");
  await company.getByLabel("Modelo").selectOption("segundo:1b");
  await company.getByRole("button", { name: "Ligar IA" }).click();
  await expect(company.getByRole("status")).toHaveText("Ligada", {
    timeout: 60000,
  });
  await expect(company).toContainText("Responde com segundo:1b");
  await capture(page, "ia-ligada");
  await company.getByLabel("Modelo").selectOption("reprovado:1b");
  await company.getByRole("button", { name: "Usar este modelo" }).click();
  await expect(company.getByRole("status")).toHaveText("Com erro", {
    timeout: 60000,
  });
  await expect(company.getByRole("alert")).toContainText("não passou");
  await capture(page, "ia-erro");
  await company.getByRole("button", { name: "Desligar IA" }).click();
  await expect(company.getByRole("status")).toHaveText("Desligada");
  expect(errors).toEqual([]);
});

test("o operador liga e desliga um conector de uma empresa pela tela", async ({
  page,
}) => {
  test.skip(!fixture, "Requer a instalação descartável da interface");
  test.setTimeout(120000);
  const messages: string[] = [];
  page.on("dialog", (dialog) => {
    messages.push(dialog.message());
    void dialog.accept();
  });
  await signIn(page, "operator", "&plataforma=1");
  const connectors = page.getByRole("list", {
    name: "Conectores de Primeira",
  });
  const github = connectors.getByRole("listitem").filter({ hasText: "GitHub" });
  await expect(github).toContainText("Última leitura em");
  await capture(page, "conector-ligado");
  await github.getByRole("button", { name: /^Desligar/ }).click();
  await expect(github).toContainText("Desligado");
  expect(messages[0]).toContain("mas não é apagado");
  const drive = connectors
    .getByRole("listitem")
    .filter({ hasText: "Google Drive" });
  await expect(drive).toContainText("Desligado");
  await drive.getByRole("button", { name: /^Ligar/ }).click();
  await expect(drive).toContainText("Ligado");
  await expect(github).toContainText("Desligado");
  await capture(page, "conector-desligado");
});
