import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

// CREATING AN ACCOUNT (2026-12-22): with Google, or with an email and the
// code we send to it (src/components/confirm-email-step.tsx).
//
// The codes are real: Supabase's admin API makes a throwaway account and
// hands its code over without emailing anyone, and the page checks it with
// Supabase itself. Only the sign-up answer is played, as Supabase words it
// while "Confirm email" is on, so these tests don't depend on that setting.
// Every account made here is deleted at the end of its test. No AI call.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(url, process.env.SUPABASE_SECRET_KEY!, options);
const visitor = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, options);

const errorLine = (page: Page) => page.locator("p.auth-error[role=alert]");
const createButton = (page: Page) => page.getByRole("button", { name: /^(Create account|Créer mon compte)$/ });
const codeField = (page: Page) => page.locator("input#code");
const confirmButton = (page: Page) => page.getByRole("button", { name: /^(Confirm|Confirmer)$/ });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try {
      sessionStorage.setItem("linette_splash_seen", "1");
    } catch {}
  });
});

// An account waiting for its code, made with `password`.
async function unconfirmedAccount(password: string) {
  const email = `e2e-signup-${randomUUID().slice(0, 8)}@linette.app`;
  const { data, error } = await admin.auth.admin.generateLink({ type: "signup", email, password });
  if (error) throw error;
  return { email, id: data.user.id, code: data.properties.email_otp };
}

async function answerSignUp(page: Page, user: Record<string, unknown>) {
  await page.route("**/auth/v1/signup**", (route) =>
    route.fulfill({
      status: 200,
      headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
      json: { aud: "authenticated", role: "", created_at: new Date().toISOString(), ...user },
    }),
  );
}

async function fillSignUp(page: Page, email: string, password: string) {
  await page.goto("/signup");
  await page.locator("input#email").fill(email);
  await page.locator("input#password").fill(password);
  await createButton(page).click();
}

test("the emailed code finishes the sign-up, and the account keeps this person's password", async ({ page }) => {
  // Somebody else registered the address first, with a password of their own.
  const theirs = randomUUID();
  const mine = randomUUID();
  const account = await unconfirmedAccount(theirs);
  try {
    await answerSignUp(page, { id: account.id, email: account.email, identities: [{ id: account.id, provider: "email" }] });
    await fillSignUp(page, account.email, mine);

    await expect(codeField(page)).toBeFocused();
    await expect(page.locator(".auth-sub")).toContainText(account.email);

    // A wrong code says so and leaves the step open.
    const wrong = account.code.replace(/\d/g, (d) => String((Number(d) + 1) % 10));
    await codeField(page).fill(wrong);
    await confirmButton(page).click();
    await expect(errorLine(page)).toContainText(/code/i);

    // Pasted with spaces in it, as mail apps copy it.
    await codeField(page).fill(` ${account.code.slice(0, 4)} ${account.code.slice(4)} `);
    await expect(codeField(page)).toHaveValue(account.code);
    await confirmButton(page).click();
    await page.waitForURL(/\/onboarding$/, { timeout: 30_000 });

    const { error: mineFails } = await visitor.auth.signInWithPassword({ email: account.email, password: mine });
    expect(mineFails, "the password typed on this page opens the account").toBeNull();
    const { error: theirsFails } = await visitor.auth.signInWithPassword({ email: account.email, password: theirs });
    expect(theirsFails?.code, "the password of whoever registered it first").toBe("invalid_credentials");
  } finally {
    await admin.auth.admin.deleteUser(account.id);
  }
});

test("a connection lost right after the code is told, and a second press finishes with this person's password", async ({ page }) => {
  const mine = randomUUID();
  const account = await unconfirmedAccount(randomUUID());
  try {
    await answerSignUp(page, { id: account.id, email: account.email, identities: [{ id: account.id, provider: "email" }] });
    // The code is accepted, then the request that saves the password is lost.
    let saves = 0;
    await page.route("**/auth/v1/user", (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      saves += 1;
      return saves === 1 ? route.abort() : route.continue();
    });
    await fillSignUp(page, account.email, mine);
    await codeField(page).fill(account.code);
    await confirmButton(page).click();
    await expect(errorLine(page)).toBeVisible();

    await confirmButton(page).click();
    await page.waitForURL(/\/onboarding$/, { timeout: 30_000 });
    expect(saves).toBe(2);
    const { error } = await visitor.auth.signInWithPassword({ email: account.email, password: mine });
    expect(error, "the password typed on this page opens the account").toBeNull();
  } finally {
    await admin.auth.admin.deleteUser(account.id);
  }
});

test("someone who closed the app before typing the code gets the step back at sign-in", async ({ page }) => {
  const password = randomUUID();
  const account = await unconfirmedAccount(password);
  try {
    await page.goto("/login");
    await page.locator("input#email").fill(account.email);
    await page.locator("input#password").fill(password);
    await page.locator('button[type="submit"]').click();

    await expect(codeField(page)).toBeVisible();
    await codeField(page).fill(account.code);
    await confirmButton(page).click();
    await page.waitForURL(/\/onboarding$/, { timeout: 30_000 });
  } finally {
    await admin.auth.admin.deleteUser(account.id);
  }
});

test("an email that already has an account is told so, not left waiting for a code", async ({ page }) => {
  await answerSignUp(page, { id: randomUUID(), email: "e2e-taken@linette.app", identities: [] });
  await fillSignUp(page, "e2e-taken@linette.app", randomUUID());
  await expect(errorLine(page)).toContainText(/already exists|existe déjà/);
  await expect(codeField(page)).toHaveCount(0);
});

test("a new code can be asked for, and a mistyped address corrected", async ({ page }) => {
  await answerSignUp(page, { id: randomUUID(), email: "e2e-typo@linette.app", identities: [{ provider: "email" }] });
  const asked: unknown[] = [];
  await page.route("**/auth/v1/resend**", (route) => {
    if (route.request().method() === "POST") asked.push(route.request().postDataJSON());
    // The second time within the minute, in Supabase's words.
    const tooSoon = asked.length > 1;
    return route.fulfill({
      status: tooSoon ? 429 : 200,
      headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
      json: tooSoon
        ? { code: "over_email_send_rate_limit", message: "For security purposes, you can only request this after 42 seconds." }
        : {},
    });
  });
  await fillSignUp(page, "e2e-typo@linette.app", randomUUID());

  const again = page.getByRole("button", { name: /^(get a new code|demande un nouveau code)$/ });
  await again.click();
  await expect(page.locator("p[role=status]")).toBeVisible();
  expect(asked[0]).toMatchObject({ type: "signup", email: "e2e-typo@linette.app" });
  await again.click();
  await expect(errorLine(page)).toContainText(/Too many attempts|Trop de tentatives/);

  await page.getByRole("button", { name: /^(Use another email|Utiliser une autre adresse)$/ }).click();
  await expect(page.locator("input#email")).toHaveValue("e2e-typo@linette.app");
  await expect(createButton(page)).toBeEnabled();
});

test("Continue with Google creates an account from the sign-up page", async ({ page }) => {
  let asked: URL | null = null;
  await page.route("**/auth/v1/authorize**", (route) => {
    asked = new URL(route.request().url());
    return route.fulfill({ status: 200, contentType: "text/html", body: "Google" });
  });
  await page.goto("/signup");
  const home = new URL(page.url()).origin;
  await page.getByRole("button", { name: /Continue with Google|Continuer avec Google/ }).click();
  await expect.poll(() => asked?.searchParams.get("provider")).toBe("google");
  expect(asked!.searchParams.get("redirect_to")).toBe(`${home}/auth/callback?next=%2F`);
  expect(asked!.searchParams.get("code_challenge")).toBeTruthy();
});
