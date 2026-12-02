import { expect, test } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";

const fixture = process.env.KM_FR_LEGACY_FIXTURE;
const granted = process.env.KM_FR_LEGACY_GRANTED === "1";

test("Wiki em uma instalação legada atualizada", async ({ browser }) => {
  test.skip(!fixture, "A regressão requer o Compose descartável do FR-01E");
  test.setTimeout(120000);
  const { tenant, email, password, recoveryCodes } = JSON.parse(
    readFileSync(fixture!, "utf8"),
  );
  const screenshots = process.env.KM_FR_SCREENSHOTS ?? "artifacts/fr-01e";
  mkdirSync(screenshots, { recursive: true });

  const variants = [
    ["desktop", "light"],
    ["desktop", "dark"],
    ["mobile", "light"],
    ["mobile", "dark"],
  ] as const;
  for (const [index, [variant, appearance]] of variants.entries()) {
    const context = await browser.newContext({
      viewport:
        variant === "desktop"
          ? { width: 1440, height: 920 }
          : { width: 390, height: 844 },
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const failures: string[] = [];
      page.on("pageerror", (error) => failures.push(error.message));
      await page.goto("/?organizacao=" + tenant);
      await page.getByLabel("Tema").selectOption(appearance);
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
        .fill(recoveryCodes[index + (granted ? 4 : 0)]);
      await page.getByRole("button", { name: "Confirmar acesso" }).click();
      await expect(
        page.getByRole("heading", { name: "Wiki", exact: true }),
      ).toBeVisible();

      if (variant === "mobile")
        await page.getByRole("button", { name: "Expandir painel" }).click();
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
        await page
          .locator('select[name="role"]')
          .selectOption({ label: "Editor" });
        await expect(
          page.getByText(/Este papel exige permissões/),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Salvar permissão" }),
        ).toBeDisabled();
      } else {
        await page
          .getByRole("button", { name: "Novo espaço", exact: true })
          .click();
        const title = "Espaço FR-01E " + appearanceName;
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
        await page.getByRole("button", { name: title, exact: true }).click();
        const documentAction = page
          .locator("summary")
          .filter({ hasText: /^Criar documento$/ });
        await documentAction.click();
        const document = documentAction.locator("..");
        await document.getByLabel("Título").fill("Manual de instalação");
        await document.getByLabel("Conteúdo").fill("Preparar a cópia local.");
        await document.getByRole("button").click();
        await expect(
          page.getByText("Manual de instalação", { exact: true }).first(),
        ).toBeVisible();
        const editAction = page
          .locator("summary")
          .filter({ hasText: /^Editar documento$/ });
        await editAction.click();
        const editor = editAction.locator("..");
        await editor.getByLabel("Conteúdo").fill("Cópia local conferida.");
        await editor.getByRole("button", { name: "Salvar documento" }).click();
        const article = page.getByRole("article");
        await expect(article).toContainText("Cópia local conferida.");
        await article
          .getByText("Abrir editor colaborativo", { exact: true })
          .click();
        await article
          .getByRole("button", { name: "Conectar ao editor" })
          .click();
        await article
          .getByText("Versões, revisão e publicação", { exact: true })
          .click();
        await article.getByRole("button", { name: "Publicar revisão" }).click();
        await expect(article.getByText(/Publicada: revisão/)).toContainText(
          "Manual de instalação",
        );
        await page
          .getByRole("textbox", { name: "Buscar documentos" })
          .fill("Manual de instalação");
        await page.getByRole("button", { name: "Buscar", exact: true }).click();
        await expect(
          page.getByRole("button", {
            name: "Manual de instalação",
            exact: true,
          }),
        ).toBeVisible();

        await page.screenshot({
          path: screenshots + "/wiki-preenchida-" + appearanceName + ".png",
          fullPage: true,
        });

        const navigation = page.getByRole("navigation", {
          name: "Área de trabalho",
        });
        for (const [target, name] of [
          ["Chat web", "chat"],
          ["Conhecimento", "conhecimento"],
          ["Canais", "canais"],
          ["Administração", "administracao"],
          ["Minha conta", "conta"],
          ["Notificações", "notificacoes"],
        ]) {
          await navigation
            .getByRole("button", { name: target, exact: true })
            .click();
          await expect(page.locator(".km-stage")).toBeVisible();
          await page.screenshot({
            path: screenshots + "/" + name + "-" + appearanceName + ".png",
            fullPage: true,
          });
          await expect
            .poll(() =>
              page.evaluate(
                () => document.documentElement.scrollWidth <= window.innerWidth,
              ),
            )
            .toBe(true);
        }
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
      await context.close().catch(() => {});
    }
  }
});
