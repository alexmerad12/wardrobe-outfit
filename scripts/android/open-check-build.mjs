// Writes the settings of the app the emulators run (the "emulatorCheck"
// build of android/app/build.gradle): the release app's own, as
// "npx cap sync android" wrote them, plus the one switch that lets
// emulator-check.mjs talk to the page. Android opens a WebView's debugging
// socket by itself in debug builds only, and the check must run the shrunk
// release code. The app for Google Play never gets this file: it lives in
// the emulatorCheck build's own folder, and bundle-check.mjs refuses a
// bundle that has the switch on.
//
//   node scripts/android/open-check-build.mjs    (after npx cap sync android)
import fs from "node:fs";
import path from "node:path";

const sources = path.resolve(import.meta.dirname, "../../android/app/src");
const release = path.join(sources, "main/assets/capacitor.config.json");
const check = path.join(sources, "emulatorCheck/assets/capacitor.config.json");
if (!fs.existsSync(release)) {
  console.error(`${release} is missing: run "npx cap sync android" first`);
  process.exit(1);
}
const config = JSON.parse(fs.readFileSync(release, "utf8"));
config.android = { ...config.android, webContentsDebuggingEnabled: true };
fs.mkdirSync(path.dirname(check), { recursive: true });
fs.writeFileSync(check, `${JSON.stringify(config, null, "\t")}\n`);
console.log(`wrote ${path.relative(process.cwd(), check)}`);
