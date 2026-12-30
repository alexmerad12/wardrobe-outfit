// Reads the finished release bundle, the file Google Play gets, and says on
// the run page what Google's forms and rules ask about it. Used by
// .github/workflows/android.yml.
//
//   node scripts/android/bundle-check.mjs <app-release.aab> [merged manifest] [other built file ...]
//
// Four things stop the build, because Google Play or a phone would find out
// after the upload:
// - the code is not shrunk, or R8 reached less than a quarter of it. From
//   2027-02-15 Google limits the updates and the visibility of apps with
//   more than 10 MB of code and less than 25% shrunk, optimized or renamed
//   (support.google.com/googleplay/android-developer/answer/18852573);
// - the app asks for the precise position. From 2027-01-27 Google refuses
//   it to an app the approximate one is enough for (answer/16909972), and
//   the site rounds every position to about 11 km. A library can bring a
//   permission back without a line of ours changing;
// - the WebView's debugging socket is open (open-check-build.mjs opens it
//   in the emulators' copy only);
// - the file can't be read at all.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const CODE_LIMIT_MB = 10;
const LEAST_PERCENT = 25;

const [bundle, manifest, ...others] = process.argv.slice(2);
if (!bundle || !fs.existsSync(bundle)) {
  console.error("usage: node scripts/android/bundle-check.mjs <app-release.aab> [merged manifest] [other built file ...]");
  process.exit(2);
}

const unzip = (args) => execFileSync("unzip", args, { maxBuffer: 512 * 1024 * 1024 });
/** Every file in the bundle: its name and its size once unpacked. */
const entries = unzip(["-l", bundle])
  .toString("utf8")
  .split("\n")
  .map((line) => /^\s*(\d+)\s+\S+\s+\S+\s+(\S.*?)\s*$/.exec(line))
  .filter(Boolean)
  .map((match) => ({ size: Number(match[1]), name: match[2] }));
const has = (name) => entries.some((entry) => entry.name === name);
/** A file of the bundle as text, byte for byte, or null when it isn't there. */
const read = (name) => (has(name) ? unzip(["-p", bundle, name]).toString("latin1") : null);

const problems = [];

// ---------- the code ----------
const code = entries.filter((entry) => /^[^/]+\/dex\/[^/]+\.dex$/.test(entry.name));
const codeMb = code.reduce((sum, entry) => sum + entry.size, 0) / (1024 * 1024);
if (!code.length) problems.push("no code file was found in the bundle");
// R8 leaves the list of the names it shortened, which Google Play uses to
// make crash reports readable. No list means R8 did not run.
const shrunk = has("BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map");
if (!shrunk) problems.push(`the code is not shrunk (${codeMb.toFixed(1)} MB): minifyEnabled is off in android/app/build.gradle`);
// R8's own report, with the share of the code its keep rules put out of
// reach. Google reads the same file.
let reached = null;
const report = read("BUNDLE-METADATA/com.android.tools/r8.json");
if (report) {
  const stats = JSON.parse(report).stats ?? {};
  const percent = (value) => (typeof value === "number" ? Math.round((100 - value) * 10) / 10 : null);
  reached = {
    shrunk: percent(stats.noShrinkingPercentage),
    optimized: percent(stats.noOptimizationPercentage),
    renamed: percent(stats.noObfuscationPercentage),
  };
  for (const [what, value] of Object.entries(reached)) {
    if (value !== null && value < LEAST_PERCENT && codeMb > CODE_LIMIT_MB) {
      problems.push(`only ${value}% of the code can be ${what}, Google Play wants ${LEAST_PERCENT}% above ${CODE_LIMIT_MB} MB: a keep rule is too broad`);
    }
  }
}
const reachedText = !reached
  ? "no R8 report in the bundle"
  : Object.values(reached).every((value) => value === null)
    ? `R8's report has no shares, it holds: ${Object.keys(JSON.parse(report)).join(", ")}`
    : Object.entries(reached).map(([what, value]) => `${what} ${value ?? "?"}%`).join(", ");

// ---------- the permissions ----------
// The list is read from the manifest the build merged from every library.
// The precise position is looked for in the bundle's own manifest, a binary
// file in which names stay readable.
const own = read("base/manifest/AndroidManifest.xml");
if (own === null) problems.push("the bundle has no manifest");
else if (own.includes("ACCESS_FINE_LOCATION")) problems.push("the app asks for the precise position (ACCESS_FINE_LOCATION)");
const permissions =
  manifest && fs.existsSync(manifest)
    ? [...new Set([...fs.readFileSync(manifest, "utf8").matchAll(/<uses-permission\b[^>]*?android:name="([^"]+)"/g)].map((match) => match[1].replace("android.permission.", "")))].sort()
    : [];

// ---------- the debugging socket ----------
const settings = read("base/assets/capacitor.config.json");
if (settings === null) problems.push("the app's settings (capacitor.config.json) are not in the bundle: npx cap sync android did not run");
else if (JSON.parse(settings).android?.webContentsDebuggingEnabled) problems.push("the WebView's debugging socket is open in the release app");

// ---------- the rest of the forms ----------
// Native code would have to support 16 KB memory pages.
const libraries = entries.filter((entry) => entry.name.endsWith(".so")).length;
const kb = (file) => `${path.basename(file)} ${fs.existsSync(file) ? Math.round(fs.statSync(file).size / 1024) : "?"} KB`;

const escape = (text) => text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const built = [
  [bundle, ...others].map(kb).join(", "),
  process.env.VERSION_CODE ? `version code ${process.env.VERSION_CODE}` : "",
  process.env.GITHUB_SHA ? `commit ${process.env.GITHUB_SHA.slice(0, 7)}` : "",
].filter(Boolean);
console.log(
  `::notice title=Android build::${escape(
    `${built.join(", ")}. Code in the release app: ${codeMb.toFixed(1)} MB unpacked (${shrunk ? "shrunk by R8" : "NOT shrunk"}; ${reachedText}). ` +
      `Permissions in the release app: ${permissions.join(" ") || "not read"}. Native libraries: ${libraries}`,
  )}`,
);
for (const problem of problems) console.log(`::error title=Google Play would object::${escape(problem)}`);
process.exit(problems.length ? 1 : 0);
