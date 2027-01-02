import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { assertE2EAccount, signIn } from "./auth";

// The paywall inside the Android app sells through Google Play, never
// Stripe (src/lib/play-purchases.ts). A real purchase needs a phone, a
// Google account and Google Play: here a browser plays the app, with a
// stand-in for RevenueCat's plugin that records every call, and the
// server's "re-read the purchase" route answered by the test.
//
// It needs an account that is STOPPED by the paywall, so it is not part of
// the smoke suite (whose server lets the test account through):
//   - build with NEXT_PUBLIC_REVENUECAT_ANDROID_KEY=goog_e2e (any value)
//   - start the server WITHOUT the test account in CAP_BYPASS_EMAILS
//   - HARNESS_EMAIL=<the e2e account> npm run test:paywall
// When the account gets through the paywall, the tests skip and say so.
// It also runs on linette.app, whose build has the real public key since
// 2026-12-30: E2E_BASE_URL=https://linette.app and
// HARNESS_EMAIL=e2e-demo-wardrobe@linette.app, which production's paywall
// stops. Nothing is bought there: the store and the sync are the test's.

const APP_UA =
  "Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP4A.250205.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.7390.122 Mobile Safari/537.36 LinetteAndroid/1";

type Call = { method: string; options?: Record<string, unknown> };
type Store = { calls: Call[] };
// "interrupted": Android closes the app under Google's payment screen, so the
// page never gets an answer. The codes are RevenueCat's (PURCHASES_ERROR_CODE).
type Purchase = "ok" | "closed" | "fails" | "interrupted" | "owned" | "pending";
type StoreOptions = { purchase: Purchase; trial: boolean };

function installFakeStore(options: StoreOptions) {
  const store: Store = { calls: [] };
  let configuredFor: string | null = null;
  const plan = (id: string, price: number, priceString: string, perWeek: string, trial: boolean) => ({
    identifier: id,
    packageType: id === "$rc_annual" ? "ANNUAL" : "WEEKLY",
    presentedOfferingContext: { offeringIdentifier: "default" },
    product: {
      identifier: `linette_premium:${id === "$rc_annual" ? "annual" : "weekly"}`,
      price,
      priceString,
      pricePerWeekString: perWeek,
      currencyCode: "CAD",
      defaultOption: {
        freePhase: trial ? { billingPeriod: { unit: "DAY", value: 7, iso8601: "P7D" } } : null,
      },
    },
  });
  const w = window as unknown as { __store: Store; Capacitor: unknown };
  w.__store = store;
  w.Capacitor = {
    isNativePlatform: () => true,
    Plugins: {
      Purchases: {
        isConfigured: async () => ({ isConfigured: configuredFor !== null }),
        configure: async (o: { apiKey: string; appUserID: string }) => {
          store.calls.push({ method: "configure", options: o });
          configuredFor = o.appUserID;
        },
        getAppUserID: async () => ({ appUserID: configuredFor }),
        logIn: async (o: { appUserID: string }) => {
          store.calls.push({ method: "logIn", options: o });
          configuredFor = o.appUserID;
        },
        getOfferings: async () => ({
          current: {
            // Prices no page of the site contains, so a pass can only come
            // from the store's answer.
            // The free week is Google's offer on the annual plan only
            // (docs/play-billing.md, since 2026-11-26): weekly never has one.
            weekly: plan("$rc_weekly", 7.49, "CA$7.49", "CA$7.49", false),
            annual: plan("$rc_annual", 84.99, "CA$84.99", "CA$1.63", options.trial),
          },
        }),
        purchasePackage: async (o: { aPackage: { identifier: string } }) => {
          store.calls.push({ method: "purchasePackage", options: { identifier: o.aPackage.identifier } });
          if (options.purchase === "closed") throw { code: "1", message: "Purchase was cancelled." };
          if (options.purchase === "fails") throw { code: "2", message: "There was a problem with the store." };
          if (options.purchase === "owned") throw { code: "6", message: "This product is already active for the user." };
          if (options.purchase === "pending") throw { code: "20", message: "The payment is pending." };
          if (options.purchase === "interrupted") return new Promise(() => {});
          return {};
        },
        restorePurchases: async () => {
          store.calls.push({ method: "restorePurchases" });
          return {};
        },
      },
    },
  };
}

const storeCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __store: Store }).__store.calls);

/** One run of the app on this phone: a new page, so what the site keeps on
 *  the device is still there and what it keeps for a session is gone.
 *  `syncAnswers`: what the server says after each question, "has access" or
 *  not; the last answer repeats. */
async function startApp(context: BrowserContext, syncAnswers: boolean[]) {
  const page = await context.newPage();
  const requests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) requests.push(`${request.method()} ${url.pathname}`);
  });
  const answers = [...syncAnswers];
  await page.route("**/api/play/sync", (route) =>
    route.fulfill({ json: { active: answers.length > 1 ? answers.shift() : answers[0] } }),
  );
  return { page, requests };
}

/** The app going home: access is confirmed. (This server sends the unpaid
 *  test account straight back, which is not what is checked here.) */
const goesHome = (page: Page) =>
  page.waitForRequest((request) => new URL(request.url()).pathname === "/" && request.isNavigationRequest(), {
    timeout: 30_000,
  });

const syncs = (requests: string[]) => requests.filter((r) => r === "POST /api/play/sync").length;

const NOT_CONFIRMED = /Google Play hasn't confirmed a purchase|Google Play n'a pas confirmé d'achat/;

/** A signed-in page of "the app" standing on the paywall, or null when
 *  this server lets the account through (see the top of the file). */
async function paywallInApp(
  browser: Browser,
  options: Partial<StoreOptions> & { syncAnswers?: boolean[] } = {},
): Promise<{ page: Page; requests: string[] } | null> {
  const context = await browser.newContext({
    userAgent: APP_UA,
    viewport: { width: 412, height: 915 },
  });
  // tsx names nested functions through a helper the page doesn't have.
  await context.addInitScript({ content: "globalThis.__name = (fn) => fn;" });
  await context.addInitScript(installFakeStore, {
    purchase: options.purchase ?? "ok",
    trial: options.trial ?? true,
  });
  await context.addInitScript(() => {
    try {
      sessionStorage.setItem("linette_splash_seen", "1");
    } catch {}
  });
  const { page, requests } = await startApp(context, options.syncAnswers ?? [true]);

  await signIn(page);
  await page.goto("/paywall");
  if (new URL(page.url()).pathname !== "/paywall") {
    await context.close();
    return null;
  }
  return { page, requests };
}

const SKIP_REASON =
  "this server lets the test account through the paywall: start it without CAP_BYPASS_EMAILS (see the top of the file)";

test.beforeAll(() => {
  assertE2EAccount();
});

test("in the app the paywall shows Google Play's prices and terms, never the website's", async ({ browser }) => {
  const app = await paywallInApp(browser);
  test.skip(!app, SKIP_REASON);
  const { page, requests } = app!;

  await expect(page.locator('[data-play-price="annual"]')).toHaveText("CA$84.99");
  await expect(page.locator('[data-play-price="weekly"]')).toHaveText("CA$7.49");
  const body = page.locator("body");
  // 84.99 against 52 x 7.49: worked out from the store's own prices.
  // (The badge is drawn in capitals, and innerText follows the drawing.)
  await expect(body).toContainText(/Save 78%|Économise 78 %/i, { useInnerText: true });
  await expect(body).toContainText(/CA\$1\.63/, { useInnerText: true });
  // The free week Google offers sits on the annual card, with the renewal
  // price beside it; the weekly card promises none.
  const annualCard = page.locator('[data-plan="annual"]');
  await expect(annualCard).toContainText(/7-day free trial|7 jours d'essai gratuit/, { useInnerText: true });
  await expect(annualCard).toContainText(
    /Free for 7 days, then CA\$84\.99\/year|Gratuit pendant 7 jours, puis CA\$84\.99\/an/,
    { useInnerText: true },
  );
  await expect(page.locator('[data-plan="weekly"]')).not.toContainText(
    /free trial|essai gratuit|Free for|Gratuit pendant/,
    { useInnerText: true },
  );
  await expect(body).toContainText(/Google Play/, { useInnerText: true });
  // Nothing of the website's offer is visible: its prices, its checkout.
  await expect(body).not.toContainText(/79[.,]99|6[.,]99/, { useInnerText: true });
  await expect(page.getByRole("button", { name: /Restore purchase|Restaurer l'achat/ })).toBeVisible();
  await expect(page.locator('a[href="/terms"]')).toBeVisible();
  await expect(page.locator('a[href="/privacy"]')).toBeVisible();

  // The store was opened for this account: its Supabase id, nothing else.
  const configure = (await storeCalls(page)).find((c) => c.method === "configure");
  expect(String(configure?.options?.appUserID)).toMatch(/^[0-9a-f-]{36}$/);
  expect(String(configure?.options?.apiKey)).not.toBe("");
  expect(requests).not.toContain("POST /api/checkout");
  await page.context().close();
});

test("without a free trial offer from Google, none is promised", async ({ browser }) => {
  const app = await paywallInApp(browser, { trial: false });
  test.skip(!app, SKIP_REASON);
  const { page } = app!;
  await expect(page.locator('[data-play-price="weekly"]')).toHaveText("CA$7.49");
  await expect(page.locator("body")).not.toContainText(/free trial|essai gratuit|Free for|Gratuit pendant/, {
    useInnerText: true,
  });
  await page.context().close();
});

test("Continue buys the chosen plan through Google Play, then the server re-reads it", async ({ browser }) => {
  // RevenueCat can lag Google Play: the first re-read still says no.
  const app = await paywallInApp(browser, { syncAnswers: [false, true] });
  test.skip(!app, SKIP_REASON);
  const { page, requests } = app!;
  await expect(page.locator('[data-play-price="weekly"]')).toHaveText("CA$7.49");

  await page.getByRole("button", { name: /Weekly|Hebdo/ }).click();
  const leaves = goesHome(page);
  await page.getByRole("button", { name: /^(Continue|Continuer)$/ }).click();
  await leaves;

  const bought = (await storeCalls(page).catch(() => [])).filter((c) => c.method === "purchasePackage");
  // The page may already have left: the requests tell the same story.
  expect(syncs(requests)).toBe(2);
  expect(requests).not.toContain("POST /api/checkout");
  if (bought.length) expect(bought[0].options?.identifier).toBe("$rc_weekly");
  await page.context().close();
});

test("closing Google's sheet is not an error; a store failure says so; nothing is synced", async ({ browser }) => {
  for (const purchase of ["closed", "fails"] as const) {
    const app = await paywallInApp(browser, { purchase });
    test.skip(!app, SKIP_REASON);
    const { page, requests } = app!;
    await expect(page.locator('[data-play-price="annual"]')).toHaveText("CA$84.99");
    await page.getByRole("button", { name: /^(Continue|Continuer)$/ }).click();
    await expect
      .poll(async () => (await storeCalls(page)).filter((c) => c.method === "purchasePackage").length)
      .toBe(1);
    // Not "the purchase failed": an error can also come after Google took the
    // money (the phone lost its connection on the way back).
    const message = page.getByText(NOT_CONFIRMED);
    if (purchase === "closed") await expect(message).toBeHidden();
    else await expect(message).toBeVisible();
    // The button is usable again, and the annual plan (the default) was the one asked for.
    await expect(page.getByRole("button", { name: /^(Continue|Continuer)$/ })).toBeEnabled();
    expect((await storeCalls(page)).find((c) => c.method === "purchasePackage")?.options?.identifier).toBe("$rc_annual");
    expect(requests).not.toContain("POST /api/play/sync");
    await page.context().close();
  }
});

test("a purchase Android interrupted lets the person in at the next start, without paying twice", async ({ browser }) => {
  const app = await paywallInApp(browser, { purchase: "interrupted" });
  test.skip(!app, SKIP_REASON);
  const { page } = app!;
  const phone = page.context();
  await expect(page.locator('[data-play-price="annual"]')).toHaveText("CA$84.99");
  await page.getByRole("button", { name: /^(Continue|Continuer)$/ }).click();
  await expect
    .poll(async () => (await storeCalls(page)).filter((c) => c.method === "purchasePackage").length)
    .toBe(1);
  // Google's payment screen covers the app, Android closes the app, the
  // payment goes through.
  await page.close();

  // At the next start RevenueCat's library reports that purchase by itself,
  // which takes a moment: the server knows it the second time it is asked.
  const next = await startApp(phone, [false, true]);
  const leaves = goesHome(next.page);
  await next.page.goto("/paywall");
  await leaves;
  expect(syncs(next.requests)).toBe(2);

  // Settled: the paywall asks nothing the time after.
  const later = await startApp(phone, [true]);
  await later.page.goto("/paywall");
  await expect(later.page.locator('[data-play-price="annual"]')).toHaveText("CA$84.99");
  await later.page.waitForTimeout(1500);
  expect(syncs(later.requests)).toBe(0);
  await phone.close();
});

test("an interrupted purchase nobody paid for: the paywall says what to do and sells again", async ({ browser }) => {
  const app = await paywallInApp(browser, { purchase: "interrupted" });
  test.skip(!app, SKIP_REASON);
  const { page } = app!;
  const phone = page.context();
  await expect(page.locator('[data-play-price="annual"]')).toHaveText("CA$84.99");
  await page.getByRole("button", { name: /^(Continue|Continuer)$/ }).click();
  await expect
    .poll(async () => (await storeCalls(page)).filter((c) => c.method === "purchasePackage").length)
    .toBe(1);
  await page.close();

  const next = await startApp(phone, [false]);
  await next.page.goto("/paywall");
  // No second payment while the first one is being looked up.
  await expect(
    next.page.getByRole("button", { name: /Checking Google Play|Vérification auprès de Google Play/ }),
  ).toBeDisabled();
  await expect(next.page.getByText(NOT_CONFIRMED)).toBeVisible({ timeout: 20_000 });
  await expect(next.page.getByRole("button", { name: /^(Continue|Continuer)$/ })).toBeEnabled();
  const asked = syncs(next.requests);
  expect(asked).toBeGreaterThan(1);

  // Once is enough.
  await next.page.reload();
  await expect(next.page.locator('[data-play-price="annual"]')).toHaveText("CA$84.99");
  await next.page.waitForTimeout(1500);
  expect(syncs(next.requests)).toBe(asked);
  await expect(next.page.getByText(NOT_CONFIRMED)).toBeHidden();
  await phone.close();
});

test("a Google account that already pays for Linette is sent to Restore, a slow payment to wait", async ({ browser }) => {
  const cases = [
    { purchase: "owned", says: /already has a Linette subscription|a déjà un abonnement Linette/ },
    { purchase: "pending", says: /still confirming your purchase|confirme encore ton achat/ },
  ] as const;
  for (const { purchase, says } of cases) {
    const app = await paywallInApp(browser, { purchase, syncAnswers: [false] });
    test.skip(!app, SKIP_REASON);
    const { page } = app!;
    await expect(page.locator('[data-play-price="annual"]')).toHaveText("CA$84.99");
    await page.getByRole("button", { name: /^(Continue|Continuer)$/ }).click();
    await expect(page.getByText(says)).toBeVisible();
    await expect(page.getByText(NOT_CONFIRMED)).toBeHidden();
    await expect(page.getByRole("button", { name: /Restore purchase|Restaurer l'achat/ })).toBeEnabled();
    await page.context().close();
  }

  // It was this very account's purchase: straight in.
  const own = await paywallInApp(browser, { purchase: "owned", syncAnswers: [true] });
  test.skip(!own, SKIP_REASON);
  await expect(own!.page.locator('[data-play-price="annual"]')).toHaveText("CA$84.99");
  const leaves = goesHome(own!.page);
  await own!.page.getByRole("button", { name: /^(Continue|Continuer)$/ }).click();
  await leaves;
  await own!.page.context().close();
});

test("Restore asks Google Play, and says so when this Google account has nothing", async ({ browser }) => {
  const app = await paywallInApp(browser, { syncAnswers: [false] });
  test.skip(!app, SKIP_REASON);
  const { page, requests } = app!;
  await expect(page.locator('[data-play-price="annual"]')).toHaveText("CA$84.99");
  await page.getByRole("button", { name: /Restore purchase|Restaurer l'achat/ }).click();
  await expect(page.getByText(/No subscription found|Aucun abonnement trouvé/)).toBeVisible();
  expect((await storeCalls(page)).some((c) => c.method === "restorePurchases")).toBe(true);
  expect(requests).toContain("POST /api/play/sync");
  await page.context().close();
});

test("the server refuses to open Stripe's checkout for the app", async ({ browser }) => {
  const app = await paywallInApp(browser);
  test.skip(!app, SKIP_REASON);
  const { page } = app!;
  const status = await page.evaluate(async () => {
    const res = await fetch("/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plan: "annual" }),
    });
    return res.status;
  });
  expect(status).toBe(403);
  await page.context().close();
});

test("in a browser the paywall is the website's: its prices, no Restore, no Google Play", async ({ page }) => {
  await signIn(page);
  await page.goto("/paywall");
  test.skip(new URL(page.url()).pathname !== "/paywall", SKIP_REASON);
  const body = page.locator("body");
  await expect(body).toContainText(/79[.,]99/, { useInnerText: true });
  await expect(body).toContainText(/6[.,]99/, { useInnerText: true });
  // The website's free week is on the annual plan (src/lib/checkout-trial.ts).
  const annualCard = page.locator('[data-plan="annual"]');
  await expect(annualCard).toContainText(/7-day free trial|7 jours d'essai gratuit/, { useInnerText: true });
  await expect(annualCard).toContainText(
    /Free for 7 days, then \$79\.99\/year|Gratuit pendant 7 jours, puis 79,99 \$\/an/,
    { useInnerText: true },
  );
  await expect(page.locator('[data-plan="weekly"]')).not.toContainText(
    /free trial|essai gratuit|Free for|Gratuit pendant/,
    { useInnerText: true },
  );
  await expect(body).not.toContainText(/Google Play/, { useInnerText: true });
  await expect(page.getByRole("button", { name: /Restore purchase|Restaurer l'achat/ })).toBeHidden();

  // Stripe can't be reached: the page says so and can be tried again.
  await page.route("**/api/checkout", (route) => route.fulfill({ status: 500, json: { error: "played by the test" } }));
  const go = page.getByRole("button", { name: /^(Continue|Continuer)$/ });
  await go.click();
  await expect(page.getByText(/Couldn't open checkout|Impossible d'ouvrir le paiement/)).toBeVisible();
  await expect(go).toBeEnabled();
});
