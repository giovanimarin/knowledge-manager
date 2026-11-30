import { expect, test } from "@playwright/test";

test("status page uses the real API and supports checking again", async ({
  page,
}) => {
  await page.goto("/diagnostico");
  await expect(
    page.getByRole("heading", { name: "Estado do ambiente" }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Ambiente disponível");
  const response = page.waitForResponse("**/readyz");
  await page.getByRole("button", { name: "Verificar novamente" }).click();
  expect((await response).status()).toBe(200);
  await expect(page.getByRole("status")).toHaveText("Ambiente disponível");
});

test("status page exposes dependency failure without internal details", async ({
  page,
}) => {
  await page.route("**/readyz", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/problem+json",
      json: { type: "about:blank", title: "Service Unavailable", status: 503 },
    }),
  );
  await page.goto("/diagnostico");
  await expect(page.getByRole("status")).toHaveText("Ambiente indisponível");
  await expect(
    page.getByRole("button", { name: "Verificar novamente" }),
  ).toBeEnabled();
});

test("organization login rejects invalid credentials without exposing tenant data", async ({
  page,
}) => {
  await page.goto("/");
  const diagnostics = page.getByRole("heading", { name: "Estado do ambiente" });
  await expect(diagnostics).toHaveCount(0);
  await page
    .getByLabel("Identificador da organização")
    .fill("91c4c9d5-f45e-4f78-ab8f-fcf2337d86fb");
  await page
    .getByLabel("E-mail", { exact: true })
    .fill("does-not-exist@example.invalid");
  await page.getByLabel("Senha", { exact: true }).fill("intentionally-invalid");
  const response = page.waitForResponse("**/v1/sessions");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  expect((await response).status()).toBe(401);
  await expect(page.getByRole("alert")).toContainText(
    "A operação foi recusada",
  );
});

test("captures the login interface in both supported layouts", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Entrar" })).toBeVisible();
  await page.screenshot({ path: "artifacts/pkg-ux-login-desktop.png" });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.screenshot({ path: "artifacts/pkg-ux-login-mobile.png" });
});

test("local MFA setup renders a QR and opens a manual fallback", async ({
  page,
}) => {
  await page.route("**/access-context", (route) =>
    route.fulfill({ json: { defaultWorkspace: true } }),
  );
  await page.route("**/v1/sessions", (route) => {
    expect(route.request().postDataJSON().orgHint).toBe("local");
    return route.fulfill({
      json: {
        accessToken: "fixture",
        refreshToken: "fixture",
        sessionId: "fixture",
      },
    });
  });
  await page.route("**/v1/me", (route) =>
    route.fulfill({
      json: {
        id: "fixture",
        name: "Conta de teste",
        email: "fixture@example.invalid",
        tenant: "fixture",
        ssoAdmin: false,
        mfaRequired: true,
        mfaEnrolled: false,
      },
    }),
  );
  await page.route("**/v1/mfa/enroll", (route) =>
    route.fulfill({
      json: {
        uri: "otpauth://totp/KM:fixture?secret=JBSWY3DPEHPK3PXP&issuer=KM",
      },
    }),
  );
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Usar outra organização" }),
  ).toBeVisible();
  await page.locator('[name="email"]').fill("fixture@example.invalid");
  await page.getByLabel("Senha", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  const required = page.getByText(/Sua organização exige autenticação/);
  await expect(required).toBeVisible();
  await page
    .getByRole("button", { name: "Configurar autenticação em dois fatores" })
    .click();
  await expect(page.getByRole("img", { name: /QR Code/ })).toBeVisible();
  await page.getByText("Configurar com uma chave manual").click();
  await expect(
    page.getByRole("button", { name: "Copiar chave" }),
  ).toBeVisible();
  await page.screenshot({
    path: "artifacts/pkg-ux-mfa.png",
    mask: [page.locator("[data-sensitive]")],
  });
});
