import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const fixture = process.env.KM_AUTH_BROWSER_FIXTURE;
const production = process.env.KM_AUTH_BROWSER_PRODUCTION === "1";

async function signIn(page: Page, fixturePath: string) {
  const { tenant, email, password } = JSON.parse(
    readFileSync(fixturePath, "utf8"),
  );
  await page.goto("/?organizacao=" + tenant);
  const checkbox = page.getByRole("checkbox", { name: "Manter conectado" });
  if (production) await expect(checkbox).toHaveCount(0);
  else await expect(checkbox).toBeChecked();
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
}

function startCommand(command: "start" | "stop") {
  execFileSync("make", [command], { stdio: "inherit", timeout: 45000 });
}

test("sessão local, renovação, reinício e logout", async ({
  browser,
  page,
}) => {
  test.skip(!fixture, "Requer o Compose descartável do FR-01E");
  if (!fixture) return;
  test.setTimeout(120000);
  await page.clock.install();
  await signIn(page, fixture);
  if (production) {
    await expect(page.getByLabel("Código de verificação")).toBeVisible();
    return;
  }
  await expect(page.getByRole("heading", { name: "Wiki" })).toBeVisible();
  const cookieName = "__Host-km-local-session";
  const cookie = async (target: Page) =>
    (await target.context().cookies()).find(
      (entry) => entry.name === cookieName,
    );
  const original = await cookie(page);
  expect(original).toMatchObject({
    secure: true,
    httpOnly: true,
    sameSite: "Strict",
  });
  expect(original?.expires).toBeGreaterThan(Date.now() / 1000 + 6 * 86400);
  expect(original?.expires).toBeLessThan(Date.now() / 1000 + 8 * 86400);
  expect(await page.evaluate(() => document.cookie)).not.toContain(cookieName);

  const refresh = page.waitForResponse((response) =>
    response.url().endsWith("/v1/sessions/refresh"),
  );
  await page.clock.fastForward(9 * 60000);
  const rotated = await refresh;
  expect(rotated.ok()).toBe(true);
  const renewed = await rotated.json();
  expect(renewed).not.toHaveProperty("refreshToken");
  expect((await cookie(page))?.value).not.toEqual(original?.value);
  const sensitive = await page.request.post("/v1/grants", {
    headers: { Authorization: "Bearer " + renewed.accessToken },
    data: {},
  });
  expect(sensitive.status()).toBe(403);

  const storageState = await page.context().storageState();
  expect(JSON.stringify(storageState.origins)).not.toContain(
    renewed.accessToken,
  );
  await page.close();
  startCommand("stop");
  startCommand("start");

  const restored = await browser.newContext({ storageState });
  try {
    const reopened = await restored.newPage();
    await reopened.goto("/");
    await expect(reopened.getByRole("heading", { name: "Wiki" })).toBeVisible();
    await reopened.reload();
    await expect(reopened.getByRole("heading", { name: "Wiki" })).toBeVisible();
    await reopened.getByRole("button", { name: "Minha conta" }).click();
    await reopened
      .getByRole("button", { name: "Sair ou trocar de organização" })
      .click();
    await expect(
      reopened.getByRole("heading", { name: "Entrar" }),
    ).toBeVisible();
    expect(await cookie(reopened)).toBeUndefined();
    await reopened.reload();
    await expect(
      reopened.getByRole("heading", { name: "Entrar" }),
    ).toBeVisible();
  } finally {
    await restored.close();
  }
});
