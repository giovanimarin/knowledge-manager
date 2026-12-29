import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

// Runs inside scripts/interface-smoke.sh, with disposable credentials.
const fixture = process.env.KM_FIXTURE;
const { URI } = createRequire(join(process.cwd(), "apps/api/package.json"))(
  "otpauth",
);

async function signIn(page: Page, who: "operator" | "a" | "c", address = "") {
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
  const company = page.getByRole("group", { name: "IA local de Segunda" });
  await expect(company.getByRole("status")).toHaveText("Desligada");
  await company.getByLabel("Modelo").selectOption("primeiro:1b");
  await company.getByRole("button", { name: "Ligar IA" }).click();
  await expect(company.getByRole("status")).toHaveText("Ligada", {
    timeout: 60000,
  });
  await expect(company).toContainText("Responde com primeiro:1b");
  await capture(page, "ia-ligada");
  await company.getByLabel("Modelo").selectOption("reprovado:1b");
  await company.getByRole("button", { name: "Usar este modelo" }).click();
  await expect(company.getByRole("status")).toHaveText("Com erro", {
    timeout: 60000,
  });
  await expect(company.getByRole("alert")).toContainText("não passou");
  await capture(page, "ia-erro");

  // With Ollama stopped the screen explains and the rest goes on.
  const ollama = (stopped: boolean) =>
    fetch(process.env.KM_OLLAMA_URL + "/test", {
      method: "POST",
      body: JSON.stringify({ stopped }),
    });
  const again = page.getByRole("button", { name: "Atualizar", exact: true });
  await ollama(true);
  await again.click();
  await expect(
    page.getByText("O Ollama não está respondendo.", { exact: false }),
  ).toBeVisible();
  await capture(page, "ia-ollama-parado");
  await ollama(false);
  await again.click();
  await expect(page.getByText("O Ollama está respondendo.")).toBeVisible();

  // The administration of this one withdrew the model, and that is kept.
  const withdrawn = page.getByRole("group", { name: "IA local de Primeira" });
  await withdrawn.getByLabel("Modelo").selectOption("segundo:1b");
  await withdrawn.getByRole("button", { name: "Ligar IA" }).click();
  await expect(withdrawn.getByRole("alert")).toContainText(
    "A administração da empresa desativou este modelo",
    { timeout: 60000 },
  );
  await withdrawn.getByRole("button", { name: "Desligar IA" }).click();
  await expect(withdrawn.getByRole("status")).toHaveText("Desligada");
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

test("o operador faz um backup pela tela", async ({ page }) => {
  test.skip(!fixture, "Requer a instalação descartável da interface");
  test.setTimeout(240000);
  await signIn(page, "operator", "&plataforma=1");
  const backups = page.getByRole("region", { name: "Backups" });
  const rows = backups.getByRole("row");
  await expect(rows.nth(1)).toContainText("Pronto, conferido em");
  const before = await rows.count();

  // Another key: shown once, and it counts only when pasted back.
  await backups.getByText("Trocar a chave de recuperação").click();
  await backups.getByRole("button", { name: "Criar outra chave" }).click();
  const shown = backups.getByLabel("Chave de recuperação", { exact: true });
  await expect(shown).toHaveValue(/^AGE-SECRET-KEY-1/);
  const key = await shown.inputValue();
  const typed = backups.getByLabel("Cole aqui a chave que você guardou");
  await typed.fill("AGE-SECRET-KEY-1ERRADA");
  await backups.getByRole("button", { name: "Confirmar que guardei" }).click();
  await expect(backups.getByRole("alert")).toContainText("não é a chave");
  await typed.fill(key);
  await backups.getByRole("button", { name: "Confirmar que guardei" }).click();
  await expect(shown).toHaveCount(0);

  await backups.getByRole("button", { name: "Fazer backup agora" }).click();
  await expect(backups).toContainText("Você pode fechar esta página");
  // Leaving does not stop it. Without the page, another entry is needed.
  await page.goto("about:blank");
  await signIn(page, "operator", "&plataforma=1");
  await expect(rows).toHaveCount(before + 1, { timeout: 90000 });
  await capture(page, "backups");
});

test("o operador muda a agenda dos backups pela tela", async ({ page }) => {
  test.skip(!fixture, "Requer a instalação descartável da interface");
  test.setTimeout(120000);
  await signIn(page, "operator", "&plataforma=1");
  const backups = page.getByRole("region", { name: "Backups" });
  await backups.getByText("Agenda e cópias guardadas").click();
  const agenda = backups.getByRole("form", { name: "Agenda de backups" });
  await agenda.getByLabel("Frequência").selectOption("week");
  await agenda
    .getByRole("combobox", { name: "Dia", exact: true })
    .selectOption("1");
  await agenda.getByLabel("Horário", { exact: true }).fill("04:30");
  await agenda.getByLabel("Cópias semanais").fill("6");
  await agenda.getByRole("button", { name: "Salvar agenda" }).click();
  await expect(backups.getByText("Agenda salva.")).toBeVisible();
  await expect(backups).toContainText(/Próximo: .*04:30/);

  const saved = page.waitForEvent("download");
  await backups.getByRole("button", { name: "Baixar cópia" }).first().click();
  expect((await saved).suggestedFilename()).toMatch(/\.kmbackup$/);
  await capture(page, "agenda");
});

test("a empresa recupera do backup pela tela", async ({ page, browser }) => {
  test.skip(!fixture, "Requer a instalação descartável da interface");
  test.setTimeout(240000);
  await signIn(page, "operator", "&plataforma=1");
  const backups = page.getByRole("region", { name: "Backups" });
  await backups
    .getByRole("button", { name: "Testar este backup" })
    .first()
    .click();
  await expect(
    backups.getByText(/Testado em .*banco e arquivos batem/).first(),
  ).toBeVisible({ timeout: 90000 });
  await capture(page, "teste-do-backup");

  const context = await browser.newContext();
  const admin = await context.newPage();
  await signIn(admin, "a");
  await admin.getByRole("button", { name: "Administração" }).click();
  await admin.getByRole("button", { name: "Recuperar do backup" }).click();
  const recovery = admin.getByRole("region", { name: "Recuperar do backup" });
  await recovery
    .getByRole("button", { name: "Ver backups disponíveis" })
    .click();
  await recovery
    .getByRole("button", { name: "Ver itens deste backup" })
    .click();
  await recovery.getByLabel("Título").fill("Portaria");
  await recovery.getByLabel("Marcar Portaria", { exact: true }).check();
  await capture(admin, "recuperar");
  await recovery
    .getByRole("button", { name: "Recuperar como rascunho (1)" })
    .click();
  await expect(
    recovery.getByRole("listitem").filter({ hasText: "Portaria" }),
  ).toContainText("pronto como rascunho", { timeout: 90000 });
  await capture(admin, "recuperado");
  await context.close();
});

test("o operador volta uma empresa pela tela", async ({ page }) => {
  test.skip(!fixture, "Requer a instalação descartável da interface");
  test.setTimeout(240000);
  await signIn(page, "operator", "&plataforma=1");
  const backups = page.getByRole("region", { name: "Backups" });
  await backups
    .getByText("Voltar uma empresa para a data de um backup")
    .click();
  const restores = backups.getByRole("region", { name: "Voltar uma empresa" });
  await restores.getByLabel("Empresa").selectOption({ label: "Primeira" });
  await restores.getByRole("button", { name: "Ver o que muda" }).click();
  const form = restores.getByRole("form", { name: "Confirmar a volta" });
  const confirm = form.getByRole("button", { name: "Voltar a empresa" });
  await expect(confirm).toBeDisabled();
  await form.getByRole("textbox").fill("Primeira");
  await capture(page, "voltar-empresa");
  await confirm.click();
  // From here on, the first of the list is the new one.
  await expect(restores.getByText("Pedido registrado.")).toBeVisible();
  const last = restores
    .getByRole("list", { name: "Pedidos de volta" })
    .getByRole("listitem")
    .first();
  await expect(last).toContainText("A empresa esperou", { timeout: 120000 });
  await expect(last.getByRole("button", { name: "Desfazer" })).toBeVisible();
  await capture(page, "empresa-voltou");
});

test("o operador cria plano, empresa de teste, fatura e pagamento pela tela", async ({
  page,
  browser,
}) => {
  test.skip(!fixture, "Requer a instalação descartável da interface");
  test.setTimeout(240000);
  await signIn(page, "operator", "&plataforma=1");
  await page.getByText("Planos e faturas de teste").click();
  const billing = page.getByRole("region", { name: "Planos e faturas" });
  await expect(billing).toContainText("Modo de teste, nada é cobrado");
  await billing.getByRole("button", { name: "Criar plano" }).click();
  const plan = billing.getByRole("form", { name: "Plano", exact: true });
  await plan.getByLabel("Nome").fill("Equipe");
  await plan.getByLabel("Preço por mês, em reais").fill("149.9");
  await plan.getByLabel("Limite de pessoas").fill("20");
  await plan.getByLabel("Armazenamento em GB").fill("5");
  await plan.getByRole("button", { name: "Salvar plano" }).click();
  await expect(billing.getByRole("table", { name: "Planos" })).toContainText(
    "149,90",
  );

  await page.getByRole("button", { name: "Provisionar empresa" }).click();
  await page.getByLabel("Empresa", { exact: true }).last().fill("Pela tela");
  await page.getByLabel("Responsável").fill("Pessoa de teste");
  await page.getByLabel("E-mail de convite").fill("tela@example.invalid");
  await page
    .getByRole("combobox", { name: "Plano", exact: true })
    .last()
    .selectOption({ label: "Equipe (preço de teste)" });
  await page.getByRole("checkbox", { name: /^Empresa de teste/ }).check();
  await page.getByLabel(/Registrar termos/).check();
  await page
    .getByRole("button", { name: "Provisionar e gerar convite" })
    .click();
  await expect(page.getByLabel("Link do convite")).toBeAttached();
  await page.keyboard.press("Escape");

  await billing
    .getByRole("combobox", { name: "Empresa", exact: true })
    .selectOption({ label: "Pela tela (empresa de teste)" });
  await billing.getByRole("button", { name: "Gerar fatura de teste" }).click();
  const invoices = billing.getByRole("table", { name: "Faturas de teste" });
  await expect(invoices).toContainText("Em aberto");
  await invoices.getByRole("button", { name: "Recusado" }).click();
  await expect(invoices).toContainText("Pagamento recusado");
  await capture(page, "planos-e-faturas");
  await invoices.getByRole("button", { name: "Aprovado" }).click();
  await expect(invoices).toContainText("Paga");

  const context = await browser.newContext();
  const admin = await context.newPage();
  await signIn(admin, "c");
  await admin.getByRole("button", { name: "Administração" }).click();
  await admin.getByRole("button", { name: "Plano e faturas" }).click();
  const own = admin.getByRole("region", { name: "Plano e faturas" });
  await expect(own).toContainText("Modo de teste, nada é cobrado");
  await expect(own).not.toContainText("Equipe");
  await capture(admin, "plano-da-empresa");
  await context.close();
});

test("a falta de pagamento vai do vencimento à suspensão e volta pela tela", async ({
  page,
  browser,
}) => {
  test.skip(!fixture, "Requer a instalação descartável da interface");
  test.setTimeout(240000);
  await signIn(page, "operator", "&plataforma=1");
  await page.getByText("Planos e faturas de teste").click();
  const billing = page.getByRole("region", { name: "Planos e faturas" });
  await billing
    .getByRole("combobox", { name: "Empresa", exact: true })
    .selectOption({ label: "Empresa em atraso (empresa de teste)" });
  await billing.getByRole("button", { name: "Gerar fatura de teste" }).click();
  const late = billing.getByRole("region", { name: "Falta de pagamento" });
  await late
    .getByRole("button", { name: "Simular falta de pagamento" })
    .click();
  await expect(late).toContainText("Situação: Primeiro aviso");

  const context = await browser.newContext();
  const admin = await context.newPage();
  await signIn(admin, "c");
  const notice = admin.getByRole("region", { name: "Situação da empresa" });
  await expect(notice).toContainText("primeiro aviso");

  const ahead = async (days: number, situation: string) => {
    await late.getByRole("spinbutton").fill(String(days));
    await late.getByRole("button", { name: "Avançar", exact: true }).click();
    await expect(late).toContainText("Situação: " + situation);
  };
  await ahead(4, "Segundo aviso");
  await ahead(5, "IA pausada");
  await ahead(5, "Somente leitura");
  // Each change of area reads the situation again.
  await admin.getByRole("button", { name: "Administração" }).click();
  await expect(notice).toContainText("somente leitura");
  await expect(notice).toContainText("a empresa é suspensa");
  await capture(admin, "somente-leitura");
  await ahead(15, "Suspensa");
  await capture(page, "falta-de-pagamento");
  await admin.reload();
  await expect(admin.getByLabel("Senha", { exact: true })).toBeVisible();

  await late.getByRole("button", { name: "Simular pagamento" }).click();
  await expect(late).toContainText("Situação: Em dia");
  await signIn(admin, "c");
  await expect(notice).toHaveCount(0);
  await context.close();
});
