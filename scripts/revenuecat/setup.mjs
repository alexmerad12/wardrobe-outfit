// Linette's RevenueCat project as code (docs/play-billing.md, section 4): the Google Play app, the two
// products, the entitlement, the default offering with its two packages, the webhook, and the settings
// the site reads on Vercel. Safe to run again: it looks first and creates only what is missing.
//
//   npx @revenuecat/cli@1.2.0 auth login --oauth      once, in the owner's browser
//   node scripts/revenuecat/setup.mjs --look          says what exists, changes nothing
//   node scripts/revenuecat/setup.mjs                 creates what is missing
//   node scripts/revenuecat/setup.mjs --server-key    the server's secret key: copy it in RevenueCat's
//                                                     dashboard first, it is read from the clipboard
//   npx @revenuecat/cli@1.2.0 auth logout             when done: that login can do everything on the account
//
// No secret is ever printed or written to disk. The webhook's Authorization value is made here and given
// to RevenueCat and to Vercel. The server's key cannot be made here: RevenueCat's API creates v2 keys
// only, and the server uses API v1 (src/lib/play-billing-server.ts), which refuses them.
//
// RC_BIN: the path of an rc program to use instead of npx's.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const LOOK = process.argv.includes("--look");
const SERVER_KEY = process.argv.includes("--server-key");
const RC_PACKAGE = "@revenuecat/cli@1.2.0";

const PROJECT = "Linette";
const PACKAGE_NAME = "app.linette";
const SUBSCRIPTION = "linette_premium";
const ENTITLEMENT = "premium";
const OFFERING = "default";
const PLANS = [
  { basePlan: "weekly", name: "Linette weekly", packageKey: "$rc_weekly", packageName: "Weekly" },
  { basePlan: "annual", name: "Linette annual", packageKey: "$rc_annual", packageName: "Annual" },
];
const WEBHOOK_URL = "https://linette.app/api/revenuecat/webhook";

const say = (state, what) => console.log(`${state.padEnd(8)} ${what}`);

const parsed = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** One call to RevenueCat's API v2, signed in as the owner through its own tool. */
function rc(method, path, body) {
  const options = { input: body ? JSON.stringify(body) : "", encoding: "utf8" };
  // The body goes through stdin: "$rc_weekly" would not survive a shell.
  const args = ["api", method, path, "--json", "--no-input", ...(body ? ["--body=@-"] : [])];
  const run = process.env.RC_BIN
    ? spawnSync(process.env.RC_BIN, args, options)
    : spawnSync(`npx --yes ${RC_PACKAGE} ${args.map((a) => `"${a}"`).join(" ")}`, { ...options, shell: true });
  const answer = parsed(run.stdout);
  if (run.status !== 0 || !answer) {
    // The tool writes its errors, JSON too, on the error output.
    const reason = parsed(run.stderr)?.error?.message ?? (run.stderr || run.error?.message || "no answer");
    throw new Error(`${method} ${path}: ${reason.trim().slice(0, 300)}`);
  }
  return answer;
}

const list = (path) => rc("GET", `${path}?limit=100`).items ?? [];

/** What exists already, or the new one. Null when it is missing and we only look. */
function ensure(what, path, isIt, body) {
  const found = list(path).find(isIt);
  if (found) {
    say("exists", what);
    return found;
  }
  if (LOOK) {
    say("MISSING", what);
    return null;
  }
  const made = rc("POST", path, body);
  say("created", what);
  return made;
}

/** Give Vercel one setting, for production and previews. The value goes through stdin. */
function vercelSetting(name, value, sensitive) {
  for (const target of ["production", "preview"]) {
    // Without --non-interactive it asks which branch a preview setting is for.
    const run = spawnSync(
      `vercel env add ${name} ${target} ${sensitive ? "--sensitive" : "--no-sensitive"} --force --yes --non-interactive`,
      { input: value, encoding: "utf8", shell: true },
    );
    if (run.status !== 0) {
      const said = `${run.stdout}\n${run.stderr}`.trim().slice(-300);
      throw new Error(`Vercel refused ${name} (${target}): ${said}`);
    }
    say("set", `Vercel ${target}: ${name}`);
  }
}

function setUpProject() {
  const project = ensure(`project "${PROJECT}"`, "/projects", (p) => p.name === PROJECT, { name: PROJECT });
  if (!project) return;
  const base = `/projects/${project.id}`;

  const app = ensure(
    `Google Play app ${PACKAGE_NAME}`,
    `${base}/apps`,
    (a) => a.type === "play_store" && a.play_store?.package_name === PACKAGE_NAME,
    { name: "Linette (Google Play)", type: "play_store", play_store: { package_name: PACKAGE_NAME } },
  );
  const entitlement = ensure(
    `entitlement "${ENTITLEMENT}"`,
    `${base}/entitlements`,
    (e) => e.lookup_key === ENTITLEMENT,
    { lookup_key: ENTITLEMENT, display_name: "Linette subscription" },
  );
  const offering = ensure(`offering "${OFFERING}"`, `${base}/offerings`, (o) => o.lookup_key === OFFERING, {
    lookup_key: OFFERING,
    display_name: "Linette subscription",
  });
  if (!app || !entitlement || !offering) return;

  if (offering.is_current) say("exists", "the offering is the current one");
  else if (LOOK) say("MISSING", "the offering is not the current one");
  else {
    rc("POST", `${base}/offerings/${offering.id}`, { is_current: true });
    say("set", "the offering is the current one");
  }

  const entitled = new Set(list(`${base}/entitlements/${entitlement.id}/products`).map((p) => p.id));
  for (const plan of PLANS) {
    const storeId = `${SUBSCRIPTION}:${plan.basePlan}`;
    const product = ensure(
      `product ${storeId}`,
      `${base}/products`,
      (p) => p.store_identifier === storeId && p.app_id === app.id,
      { store_identifier: storeId, app_id: app.id, type: "subscription", display_name: plan.name },
    );
    const pack = ensure(
      `package ${plan.packageKey}`,
      `${base}/offerings/${offering.id}/packages`,
      (p) => p.lookup_key === plan.packageKey,
      { lookup_key: plan.packageKey, display_name: plan.packageName },
    );
    if (!product || !pack) continue;

    if (entitled.has(product.id)) say("exists", `${storeId} gives "${ENTITLEMENT}"`);
    else if (LOOK) say("MISSING", `${storeId} does not give "${ENTITLEMENT}"`);
    else {
      rc("POST", `${base}/entitlements/${entitlement.id}/actions/attach_products`, { product_ids: [product.id] });
      say("set", `${storeId} gives "${ENTITLEMENT}"`);
    }

    const sold = list(`${base}/packages/${pack.id}/products`).some((p) => (p.product ?? p).id === product.id);
    if (sold) say("exists", `${plan.packageKey} sells ${storeId}`);
    else if (LOOK) say("MISSING", `${plan.packageKey} does not sell ${storeId}`);
    else {
      rc("POST", `${base}/packages/${pack.id}/actions/attach_products`, {
        products: [{ product_id: product.id, eligibility_criteria: "all" }],
      });
      say("set", `${plan.packageKey} sells ${storeId}`);
    }
  }

  // The app's public key ("goog_..."), which ships in the site's own code.
  const publicKey = list(`${base}/apps/${app.id}/public_api_keys`).find((k) => k.key?.startsWith("goog_"))?.key;
  if (!publicKey) say("MISSING", "the app's public key");
  else if (LOOK) say("exists", "the app's public key");
  else vercelSetting("NEXT_PUBLIC_REVENUECAT_ANDROID_KEY", publicKey, false);

  // An existing webhook is left alone: its Authorization value cannot be read back, and a new one on
  // either side alone would refuse every event. To change it, delete the webhook and run this again.
  const webhooks = `${base}/integrations/webhooks`;
  if (list(webhooks).some((w) => w.url === WEBHOOK_URL)) say("exists", `webhook ${WEBHOOK_URL}`);
  else if (LOOK) say("MISSING", `webhook ${WEBHOOK_URL}`);
  else {
    const authorization = `Bearer ${randomBytes(32).toString("base64url")}`;
    // Vercel first: if it fails, there is no webhook yet and a second run starts clean.
    vercelSetting("REVENUECAT_WEBHOOK_AUTH", authorization, true);
    rc("POST", webhooks, { name: "Linette server", url: WEBHOOK_URL, authorization_header: authorization });
    say("created", `webhook ${WEBHOOK_URL}`);
  }
  console.log(LOOK ? "\nNothing was changed." : "\nRedeploy the site: the public key is read when it is built.");
}

/** The server's key, from the clipboard: tried against API v1 with the two calls the server depends on. */
async function setServerKey() {
  const clipboard = (command) =>
    spawnSync("powershell.exe", ["-NoProfile", "-Command", command], { encoding: "utf8" }).stdout?.trim() ?? "";
  const key = clipboard("Get-Clipboard -Raw");
  if (!/^sk_\w+$/.test(key)) throw new Error('The clipboard does not hold a RevenueCat secret key ("sk_...").');

  const customer = `https://api.revenuecat.com/v1/subscribers/linette-setup-check-${randomBytes(6).toString("hex")}`;
  const ask = (method) =>
    fetch(customer, { method, headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
  const read = await ask("GET");
  if (!read.ok) {
    const { code, message } = await read.json().catch(() => ({}));
    throw new Error(`API v1 refused this key (${read.status}${code ? `, code ${code}` : ""}): ${message ?? "no reason given"}`);
  }
  say("checked", "the key reads a customer");
  const removed = await ask("DELETE");
  if (!removed.ok) throw new Error(`API v1 lets this key read but not delete a customer (${removed.status}).`);
  say("checked", "the key deletes a customer (account deletion needs it)");

  vercelSetting("REVENUECAT_SECRET_KEY", key, true);
  clipboard("Set-Clipboard -Value ' '");
  console.log("\nThe clipboard is cleared. Redeploy the site to use the key.");
}

try {
  if (SERVER_KEY) await setServerKey();
  else setUpProject();
} catch (err) {
  console.error(`\nStopped: ${err.message}`);
  process.exitCode = 1;
}
