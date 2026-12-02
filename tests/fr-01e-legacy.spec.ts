import { expect, test } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";

const fixture = process.env.KM_FR_LEGACY_FIXTURE;
const granted = process.env.KM_FR_LEGACY_GRANTED === "1";

test("Wiki em uma instalação legada atualizada", async ({ browser }) => {
  test.skip(!fixture, "A regressão requer o Compose descartável do FR-01E");
  const { tenant, email, password, recoveryCodes } = JSON.parse(
    readFileSync(fixture!, "utf8"),
  );
  const screenshots = process.env.KM_FR_SCREENSHOTS ?? "artifacts/fr-01e";
  mkdirSync(screenshots, { recursive: true });

  for (const [index, appearance] of ["light", "dark"].entries()) {
    const context = await browser.newContext({
      viewport:
        index === 0
          ? { width: 1440, height: 920 }
          : { width: 390, height: 844 },
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      const failures: string[] = [];
      page.on("pageerror", (error) => failures.push(error.message));
      await page.goto("/?organizacao=" + tenant);
      await page.getByLabel("Tema").selectOption(appearance);
      const variant = index === 0 ? "desktop" : "mobile";
      if (!granted)
        await page.screenshot({
          path: screenshots + "/login-" + variant + "-" + appearance + ".png",
          fullPage: true,
        });
      await page.getByLabel("E-mail").first().fill(email);
      await page.getByLabel("Senha", { exact: true }).first().fill(password);
      await page.getByRole("button", { name: "Entrar", exact: true }).click();
      await page
        .getByLabel("Código de verificação")
        .fill(recoveryCodes[index + (granted ? 2 : 0)]);
      await page.getByRole("button", { name: "Confirmar acesso" }).click();
      await expect(
        page.getByRole("heading", { name: "Wiki", exact: true }),
      ).toBeVisible();

      const appearanceName = variant + "-" + appearance;
      if (!granted) {
        await expect(
          page.getByText("Criação de espaços indisponível"),
        ).toBeVisible();
        await expect(
          page.getByText("Criar espaço", { exact: true }),
        ).toHaveCount(0);
        await page.screenshot({
          path: screenshots + "/wiki-vazia-" + appearanceName + ".png",
          fullPage: true,
        });
        await page
          .getByRole("button", { name: "Ver permissões da empresa" })
          .click();
        await expect(
          page.getByRole("heading", { name: "Permissões", exact: true }),
        ).toBeVisible();
        await page.getByLabel("Papel", { exact: true }).selectOption({
          label: "Editor",
        });
        await expect(
          page.getByText(/Este papel exige permissões/),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Salvar permissão" }),
        ).toBeDisabled();
      } else {
        await page
          .locator("summary")
          .filter({ hasText: /^Criar espaço$/ })
          .click();
        const title = "Espaço FR-01E " + appearance;
        await page.getByLabel("Nome do espaço").fill(title);
        const created = page.waitForResponse(
          (response) =>
            response.url().endsWith("/v1/wiki/spaces") &&
            response.request().method() === "POST",
        );
        await page
          .getByRole("button", { name: "Criar espaço", exact: true })
          .click();
        expect((await created).ok()).toBe(true);
        await page
          .getByLabel("Espaço", { exact: true })
          .selectOption({ label: title });
        await page.getByText("Criar documento", { exact: true }).click();
        const document = page
          .getByText("Criar documento", { exact: true })
          .locator("..");
        await document.getByLabel("Título").fill("Manual de instalação");
        await document.locator("button").click();
        await expect(
          page.getByText("Manual de instalação", { exact: true }).first(),
        ).toBeVisible();
        await page.screenshot({
          path: screenshots + "/wiki-preenchida-" + appearanceName + ".png",
          fullPage: true,
        });
      }
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        )
        .toBe(true);
      expect(failures).toEqual([]);
    } finally {
      await context.close();
    }
  }
});
