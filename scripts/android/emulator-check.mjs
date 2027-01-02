// Drives the Android app on an emulator and checks what only a real
// Android system can show: that it installs and starts, loads the site,
// carries the app's user agent and the native bridge, lays the page out
// clear of the system bars, handles Back, keeps cookies across a restart,
// gives the page the approximate position, opens Android's share sheet and
// a Chrome tab, starts the purchases library, keeps to Google Play's memory
// limits, follows dark mode, takes back the link from Google's sign-in
// (also after Android closed the app) and shows the offline page. Used by
// .github/workflows/android.yml (this PC has no Android SDK). No account
// and no secret: everything happens signed out.
//
//   node scripts/android/emulator-check.mjs <app.apk> [output folder] [position]
//
// The app it runs is the release app, shrunk by R8 the way Google Play
// gets it (build type "emulatorCheck", android/app/build.gradle): what R8
// removed by mistake shows here first. It talks to the app two ways: adb
// (install, keys, screenshots) and the WebView's debugging socket, which
// that build opens (open-check-build.mjs; Chrome DevTools protocol over
// Node's own WebSocket, no dependency). With "position" as the last word
// only the position is checked, for an Android whose WebView is too old
// for the site.
// Output folder: screenshots, report.txt, annotations.txt (GitHub
// workflow commands the workflow prints on the run page), logcat.txt.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const apk = process.argv[2];
const outDir = path.resolve(process.argv[3] ?? "android-check");
const only = process.argv[4] ?? "";
if (!apk || !fs.existsSync(apk) || !["", "position"].includes(only)) {
  console.error("usage: node scripts/android/emulator-check.mjs <app.apk> [output folder] [position]");
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });

const PKG = "app.linette";
const ACTIVITY = `${PKG}/.MainActivity`;
const SITE = "https://linette.app";
const PORT = 9222;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- adb ----------
function adb(args, options = {}) {
  return execFileSync("adb", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: 180_000, ...options });
}
/** A device shell command; never throws, returns whatever was printed. */
function sh(command) {
  try {
    return adb(["shell", command]);
  } catch (error) {
    return `${error.stdout ?? ""}${error.stderr ?? ""}` || String(error.message);
  }
}
const focusedWindow = () => sh("dumpsys window | grep -E 'mCurrentFocus|mFocusedApp'").replace(/\s+/g, " ").trim();
// A busy emulator can raise "Pixel Launcher isn't responding" over the
// app. The dialog takes the keys meant for the app (in one run Back went
// to it and three checks failed for that reason alone). Tap "Wait" until
// none is left, and keep the names for the report.
const closedDialogs = [];
async function dismissSystemDialogs() {
  for (let i = 0; i < 6; i++) {
    const dialog = /Application (?:Not Responding|Error): ([\w.]+)/.exec(sh("dumpsys window | grep mCurrentFocus"));
    if (!dialog) return;
    closedDialogs.push(dialog[1]);
    const tree = sh("uiautomator dump /sdcard/ci-ui.xml >/dev/null 2>&1; cat /sdcard/ci-ui.xml");
    const button =
      /text="Wait"[^>]*?bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(tree) ??
      /text="Close app"[^>]*?bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(tree);
    if (button) sh(`input tap ${(Number(button[1]) + Number(button[3])) >> 1} ${(Number(button[2]) + Number(button[4])) >> 1}`);
    else sh("input keyevent KEYCODE_ESCAPE");
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}
const appPid = () => {
  const pid = sh(`pidof ${PKG}`).trim().split(/\s+/)[0];
  return /^\d+$/.test(pid ?? "") ? pid : null;
};
/** A screenshot, saved when it has a name. Null when the emulator can't
 *  take one (screencap crashed on the Android 17 image, 2026-11-13). */
let screenshotFailures = 0;
function capture(name) {
  // After two failures in a row, stop asking: each failed try is a native
  // crash of the tool, which fills the crash log the report quotes.
  if (screenshotFailures >= 2) return null;
  try {
    const png = execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 256 * 1024 * 1024, timeout: 60_000 });
    if (png.length < 1000) throw new Error("empty screenshot");
    if (name) fs.writeFileSync(path.join(outDir, `${name}.png`), png);
    screenshotFailures = 0;
    return png;
  } catch {
    screenshotFailures++;
    return null;
  }
}

/** Why the app's process ended, in Android's own words, and the part of
 *  the crash log that names the app. */
function whyTheAppDied() {
  const exits = sh(`dumpsys activity exit-info ${PKG}`)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /reason=|description=|subreason=|importance=/.test(line))
    .slice(0, 4)
    .join(" ; ");
  const crashLog = sh("logcat -d -b crash");
  const at = crashLog.indexOf(PKG);
  const excerpt = at === -1 ? "the crash log has no entry for the app" : crashLog.slice(Math.max(0, at - 400), at + 1400).replace(/\s*\n\s*/g, " | ");
  return `${exits || "no exit record"} || ${excerpt}`.slice(0, 2600);
}
/** What Android wrote down about the end of that one process of the app
 *  (it can take a moment), and the last apps its memory killer closed. */
async function howItEnded(pid) {
  let record;
  for (let i = 0; i < 5 && !record; i++) {
    if (i) await sleep(1000);
    record = sh(`dumpsys activity exit-info ${PKG}`)
      .split(/ApplicationExitInfo #\d+:/)
      .find((block) => new RegExp(`\\bpid=${pid}\\b`).test(block));
  }
  const lines = (record ?? "").split("\n").map((line) => line.trim());
  const kills = sh("logcat -d -v brief -s lowmemorykiller:I | grep -F Kill | tail -n 2").trim().replace(/\s*\n\s*/g, " | ");
  return `${lines.filter((line) => /reason=|importance=/.test(line)).join(" ; ").slice(0, 400) || "Android kept no record of its end"}${kills ? ` ; memory killer: ${kills.slice(0, 500)}` : ""}`;
}

/** The first crash of Android's own processes in the crash log, or what
 *  the main log says about the system being restarted. */
function systemCrash() {
  const crashLog = sh("logcat -d -b crash");
  const at = crashLog.search(/FATAL EXCEPTION IN SYSTEM PROCESS|>>> system_server <<<|>>> \/system\/bin\/surfaceflinger <<<|>>> com\.android\.systemui <<</);
  const crash = at === -1 ? "no crash of a system process in the crash log" : crashLog.slice(at, at + 1700).replace(/\s*\n\s*/g, " | ");
  const restarts = sh("logcat -d -b main,system | grep -m 4 -iE 'WATCHDOG KILLING SYSTEM PROCESS|Exit zygote because system server|system_server.*(died|crashed)|Boot is finished'")
    .replace(/\s*\n\s*/g, " | ")
    .trim();
  return `${crash} || main log: ${restarts || "nothing about a restart"}`.slice(0, 2600);
}

// ---------- results ----------
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail: String(detail) });
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}${detail ? `: ${detail}` : ""}`);
  return Boolean(ok);
}
function note(name, detail) {
  results.push({ name, ok: null, detail: String(detail) });
  console.log(`note  ${name}: ${detail}`);
}

// ---------- screenshots as numbers ----------
// screencap writes an 8-bit RGB or RGBA PNG. Decoding it here lets the
// report say how bright a frame is (a white flash at launch shows up as a
// number) without anyone opening the image.
function decodePng(buffer) {
  let offset = 8;
  let width = 0, height = 0, channels = 0;
  const chunks = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0) throw new Error("unexpected PNG format");
      channels = data[9] === 6 ? 4 : data[9] === 2 ? 3 : 0;
      if (!channels) throw new Error(`unexpected PNG colour type ${data[9]}`);
    } else if (type === "IDAT") chunks.push(data);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  const raw = zlib.inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    const here = y * stride;
    const above = here - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[here + x - channels] : 0;
      const b = y ? pixels[above + x] : 0;
      const c = y && x >= channels ? pixels[above + x - channels] : 0;
      let value = raw[line + x];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[here + x] = value & 255;
    }
  }
  return { width, height, channels, pixels };
}
/** Mean brightness (0 black, 255 white) of a horizontal band of a frame. */
function brightness(png, from = 0, to = 1) {
  if (!png) return -1;
  const { width, height, channels, pixels } = decodePng(png);
  let sum = 0, count = 0;
  for (let y = Math.floor(height * from); y < Math.floor(height * to); y += 4) {
    for (let x = 0; x < width; x += 4) {
      const i = (y * width + x) * channels;
      sum += 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
      count++;
    }
  }
  return count ? Math.round(sum / count) : -1;
}

// ---------- the WebView's debugging socket ----------
class Devtools {
  /** Connects to a page of the app's process with that number. */
  static async open(url, pid) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", () => reject(new Error("the debugging socket refused the connection")), { once: true });
    });
    return new Devtools(socket, pid);
  }
  constructor(socket, pid) {
    this.socket = socket;
    this.pid = pid;
    this.gone = false;
    this.lastId = 0;
    this.waiting = new Map();
    socket.addEventListener("message", (message) => {
      const data = JSON.parse(message.data);
      const waiter = this.waiting.get(data.id);
      if (!waiter) return;
      this.waiting.delete(data.id);
      if (data.error) waiter.reject(new Error(data.error.message));
      else waiter.resolve(data.result);
    });
    // The connection ends with the page: nothing will answer any more.
    socket.addEventListener("close", () => {
      this.gone = true;
      for (const waiter of this.waiting.values()) waiter.reject(new Error("the page is gone"));
      this.waiting.clear();
    });
  }
  send(method, params = {}) {
    if (this.gone) return Promise.reject(new Error(`${method}: the page is gone`));
    const id = ++this.lastId;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.waiting.delete(id)) reject(new Error(`${method} got no answer`));
      }, 30_000);
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  /** Runs JavaScript in the page and returns its (JSON) value. */
  async run(expression) {
    const answer = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (answer.exceptionDetails) {
      throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
    }
    return answer.result.value;
  }
  close() {
    try {
      this.socket.close();
    } catch {}
  }
}

async function connect(timeoutMs = 150_000) {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    const pid = appPid();
    if (!pid) last = "the app is not running";
    else {
      try {
        adb(["forward", `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid}`]);
        const pages = await (await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(5000) })).json();
        const page = pages.find((entry) => entry.type === "page" && entry.webSocketDebuggerUrl);
        if (page) return await Devtools.open(page.webSocketDebuggerUrl, pid);
        last = "the WebView lists no page yet";
      } catch (error) {
        last = error.message;
      }
    }
    await sleep(1500);
  }
  throw new Error(`could not reach the app's WebView (${last})`);
}

/** Polls a page expression until it is truthy. Returns the value, or null. */
async function waitFor(page, expression, timeoutMs = 30_000, everyMs = 500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await page.run(expression);
      if (value) return value;
    } catch {
      // The page is between two documents: ask again.
    }
    await sleep(everyMs);
  }
  return null;
}
async function waitUntil(test, timeoutMs = 15_000, everyMs = 500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await test()) return true;
    await sleep(everyMs);
  }
  return false;
}
const pagePath = (page) => page.run("location.pathname").catch(() => "");
const splashGone = "!document.querySelector('.launch-splash') && document.readyState === 'complete'";

// The newer images can run the person's session as a user other than the
// system's (user 0): the app is started for whoever is in front.
let foregroundUser = "0";
function launch() {
  return sh(`am start --user ${foregroundUser} -n ${ACTIVITY}`);
}
/** The page to go on with, once the app is back after something else was in
 *  front of it. A phone short of memory closes apps that are covered, and
 *  this emulator has 2.4 GB. In run 53217192855 the app was gone after
 *  Chrome's tab, and the check waited for answers from a page that no longer
 *  existed (known-root-causes.md, 2027-01-01). The app then starts over with
 *  a new page. That is Android's doing: the report says so and the check goes
 *  on there. Any other end fails: a crash, an app that stopped responding or
 *  left by itself, no record at all, or a page that is silent while the app
 *  still runs. */
async function pageAfter(page, what) {
  const sameProcess = appPid() === page.pid;
  if (sameProcess && (await page.run("true").catch(() => false))) return page;
  const ended = sameProcess ? "the app still runs, but its page no longer answers" : await howItEnded(page.pid);
  // Android's numbers (ApplicationExitInfo): 3 low memory, 10 and up asked
  // for from outside the app, 2 ended by a signal (9 is the memory killer's).
  const byAndroid = /\breason=(3|1\d)\b/.test(ended) || /\breason=2\b.*\bstatus=9\b/.test(ended);
  if (byAndroid) note(`Android closed the app during ${what}`, ended);
  else check(`the app is still there after ${what}`, false, ended);
  page.close();
  if (!appPid()) launch();
  const fresh = await connect();
  await waitFor(fresh, splashGone, 45_000);
  return fresh;
}
/** Who is in front, which users exist, and what Android knows about the
 *  app for each of them. */
function packageState() {
  const state = sh(`dumpsys package ${PKG}`)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^User \d+:|^versionName=|^Package \[/.test(line))
    .map((line) => line.replace(/ceDataInode=\S+\s*/, "").slice(0, 150))
    .slice(0, 6)
    .join(" ; ");
  const users = sh("pm list users").split("\n").map((line) => line.trim()).filter((line) => line.startsWith("UserInfo")).join(" ");
  return `in front: user ${foregroundUser}; ${users || "no user list"}; ${state || `Android does not know ${PKG}`}; path: ${sh(`pm path ${PKG}`).trim() || "none"}`.slice(0, 900);
}

// ---------- the position for the weather ----------
/** "Use my location": the app may only ask for the approximate position
 *  (Google Play's rule, and all the site uses), and the page must get it
 *  once the person agrees. MainActivity asks the question. Capacitor's own
 *  code would refuse the page before Android 12, for want of the precise
 *  permission. */
async function checkPosition(page, sdk) {
  // What the installed app declares, every library's manifest merged in.
  const declared = [...new Set([...sh(`dumpsys package ${PKG}`).matchAll(/ACCESS_\w*LOCATION/g)].map((match) => match[0]))];
  check("the app declares the approximate position only", declared.join() === "ACCESS_COARSE_LOCATION", declared.join(", ") || "none declared");
  sh("cmd location set-location-enabled true; settings put secure location_mode 3");

  // A place to be, made up: Montreal. For an app that only holds the
  // approximate permission, WebView asks Google's location service for a
  // position from Wi-Fi and cell towers and never for the GPS (Chromium,
  // LocationProviderGmsCore), and a GPS is all an emulator has: Android's
  // own test providers stand in. Android 11 has no command to set them.
  const PLACE = [45.5017, -73.5673];
  const providers = sdk >= 31 ? ["network", "gps", "fused"] : [];
  if (providers.length) {
    const said = [sh(`appops set ${sh("id -u").trim()} android:mock_location allow`)];
    for (const provider of providers) {
      said.push(sh(`cmd location providers add-test-provider ${provider} 2>&1; cmd location providers set-test-provider-enabled ${provider} true 2>&1`));
    }
    note("a made-up place for the phone", said.join(" ").replace(/\s+/g, " ").trim().slice(0, 300) || `Montreal, through ${providers.join(", ")}`);
  }

  const ask = () =>
    page.run(`window.__ciPosition = "waiting"; navigator.geolocation.getCurrentPosition(
      (p) => { window.__ciPosition = { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy }; },
      (e) => { window.__ciPosition = { code: e.code, message: e.message }; },
      { timeout: 40000, maximumAge: 60000 }); true`);
  const answer = (timeoutMs) => waitFor(page, "window.__ciPosition !== 'waiting' && window.__ciPosition", timeoutMs);
  /** The page's answer while the phone keeps finding itself at that place. */
  const answerThere = async (timeoutMs = 50_000) => {
    const deadline = Date.now() + timeoutMs;
    let answered = null;
    while (!answered && Date.now() < deadline) {
      for (const provider of providers) sh(`cmd location providers set-test-provider-location ${provider} --location ${PLACE.join()}`);
      answered = await answer(2000);
    }
    return answered;
  };
  // (Android moves an approximate position by up to a few kilometres.)
  const isThere = (position) => Math.abs(position?.latitude - PLACE[0]) < 0.1 && Math.abs(position?.longitude - PLACE[1]) < 0.1;
  const questionUp = () => /mCurrentFocus=Window\{[^}]*(permissioncontroller|packageinstaller)/i.test(focusedWindow());
  /** Waits for Android's question, taps the button with that id (the texts
   *  change between versions) and returns what the question said. */
  const reply = async (id, screenshot) => {
    if (!(await waitUntil(questionUp, 15_000))) return null;
    let tree = "";
    let button = null;
    for (let i = 0; i < 6 && !button; i++) {
      // (The tool refuses while something on the screen still moves.)
      await sleep(1000);
      tree = sh("rm -f /sdcard/ci-ui.xml; uiautomator dump /sdcard/ci-ui.xml >/dev/null 2>&1; cat /sdcard/ci-ui.xml");
      button = new RegExp(`resource-id="[^"]*:id/${id}"[^>]*?bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`).exec(tree);
    }
    if (screenshot) capture(screenshot);
    if (button) sh(`input tap ${(Number(button[1]) + Number(button[3])) >> 1} ${(Number(button[2]) + Number(button[4])) >> 1}`);
    const said = [...tree.matchAll(/ text="([^"]+)"/g)].map((match) => match[1].replace(/&apos;|&#39;/g, "'")).join(" | ");
    return button ? said : `(no ${id}) ${said}`;
  };

  // 1. The person says no: the page hears "denied" (code 1).
  await dismissSystemDialogs();
  await ask();
  const question = await reply("permission_deny_button", "04b-position-question");
  // From Android 12 on the question says which position is meant, and
  // offers a choice when the app asked for the precise one as well.
  check(
    "Android asks about the approximate position, not the precise one",
    question && !question.startsWith("(no ") && (sdk >= 31 ? /approximate/i.test(question) && !/precise/i.test(question) : /location/i.test(question)),
    question ?? "no question came up",
  );
  const refused = await answer(20_000);
  check("a no reaches the page", refused?.code === 1, JSON.stringify(refused));

  // 2. Asked again, the person says yes.
  await waitUntil(() => !questionUp(), 8000);
  await ask();
  const again = await reply("permission_allow_foreground_only_button");
  const position = await answerThere();
  // Android 11 has no made-up place: on some runs Google's service finds the
  // emulator somewhere, on others nowhere. "Allowed but not found" is proof
  // enough that the app let the page through: refused would be code 1.
  const found = typeof position?.latitude === "number";
  check(
    "a yes gives the page a position",
    again && (providers.length ? isThere(position) : found || [2, 3].includes(position?.code)),
    `${JSON.stringify(position ?? "no answer")}${providers.length ? ` for a phone at ${PLACE.join(", ")}` : found ? " (found by Google's service)" : " (allowed, but nothing finds this emulator)"}`,
  );

  // 3. The answer is remembered by Android: no second question.
  await waitUntil(() => !questionUp(), 8000);
  await ask();
  await sleep(2500);
  const askedAgain = questionUp();
  const next = await answerThere();
  check("the next time Android does not ask again", !askedAgain && next && next.code !== 1, JSON.stringify(next));
}

// ---------- the memory Google Play counts ----------
/** The app's processes: its own, and the one that holds the page, which
 *  Android runs apart under the WebView's name and a user of its own. The
 *  list of running services says which page process works for the app. */
function memoryProcesses() {
  const app = appPid();
  const pages = new Set();
  for (const service of sh("dumpsys activity services").split("* ServiceRecord{")) {
    if (!/sandboxed_process/.test(service) || !service.includes(PKG)) continue;
    const pid = /\bapp=ProcessRecord\{\w+ (\d+):/.exec(service)?.[1];
    if (pid) pages.add(pid);
  }
  return [...(app ? [{ name: "app", pid: app }] : []), ...[...pages].map((pid) => ({ name: "page", pid }))];
}
/** Megabytes each process holds the way Google Play counts them: anonymous
 *  memory, in RAM or swapped out. NaN when a process can't be read.
 *
 *  Google counts Android's bitmaps apart while the app is in the background.
 *  Android 15 does not list them, so this gives the most they can be: all the
 *  anonymous and shared memory of the app's own process. (The page's photos
 *  are not Android bitmaps, the WebView draws those by itself.) */
function memoryOf(processes) {
  const parts = processes.map(({ name, pid }) => {
    const read = (command) => {
      const status = sh(command);
      const field = (key) => Number(new RegExp(`^${key}:\\s*(\\d+) kB`, "m").exec(status)?.[1] ?? NaN);
      const counted = field("RssAnon") + field("VmSwap");
      return { name, counted: counted / 1024, all: (field("VmRSS") + field("VmSwap")) / 1024, bitmaps: (counted + field("RssShmem")) / 1024 };
    };
    const asShell = read(`cat /proc/${pid}/status`);
    return Number.isNaN(asShell.counted) ? read(`su 0 cat /proc/${pid}/status`) : asShell;
  });
  const sum = (key) => parts.reduce((total, part) => total + part[key], 0);
  return {
    total: parts.length ? sum("counted") : NaN,
    bitmapsAtMost: parts.find((part) => part.name === "app")?.bitmaps ?? NaN,
    text: `${Math.round(sum("counted"))} MB (${parts.map((part) => `${part.name} ${Math.round(part.counted)}`).join(" + ")}; ${Math.round(sum("all"))} with the shared and file memory Google leaves out)`,
  };
}

/** Google Play judges apps on memory from February 15, 2027: anonymous
 *  memory, the WebView's page process included, as a daily 90th percentile
 *  over seven days (the rule, its sources and what was measured:
 *  docs/android-shell-plan.md, "Google Play's 2027 rules"). The wardrobe is
 *  behind the sign-in, so the page gets a stand-in for a big one: 200 photos
 *  at the size a phone loads them, two to a row, loaded as they come into
 *  view like the real ones, scrolled to the end and left open while the app
 *  goes to the background. Returns the page to go on with. */
async function checkMemory(page) {
  const PHOTOS = 200;
  // Megabytes, on phones with 4 GB of memory: the smallest it looks at. This
  // is one short run on one emulator, so the app has to stay under half.
  const LIMIT = { front: 2048, away: 1024, bitmapsAway: 200 };
  const processes = memoryProcesses();
  const ram = Number(/MemTotal:\s*(\d+)/.exec(sh("cat /proc/meminfo"))?.[1] ?? 0) / 1024 / 1024;
  note("memory, on the launch page", `${memoryOf(processes).text}, on a phone with ${ram.toFixed(1)} GB`);

  await page.run(`window.__ciWall = "drawing"; (async () => {
    const wall = document.createElement("div");
    wall.id = "ci-wall";
    wall.style.cssText = "position:fixed;inset:0;z-index:2147483647;overflow-y:auto;background:#fff;display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:12px;align-content:start";
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 640;
    const pen = canvas.getContext("2d", { willReadFrequently: true });
    for (let i = 0; i < ${PHOTOS}; i++) {
      pen.fillStyle = "#fff";
      pen.fillRect(0, 0, 640, 640);
      for (let j = 0; j < 40; j++) {
        pen.fillStyle = "hsl(" + Math.random() * 360 + " 60% " + (20 + Math.random() * 60) + "%)";
        pen.fillRect(Math.random() * 600, Math.random() * 600, 20 + Math.random() * 160, 20 + Math.random() * 160);
      }
      const file = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.8));
      const photo = new Image(640, 640);
      photo.loading = "lazy";
      photo.decoding = "async";
      photo.style.cssText = "width:100%;height:auto;aspect-ratio:1";
      photo.src = URL.createObjectURL(file);
      wall.append(photo);
    }
    document.body.append(wall);
    window.__ciWall = "ready";
  })().catch((e) => { window.__ciWall = "error: " + (e && e.message); }); true`);
  const wall = await waitFor(page, "window.__ciWall !== 'drawing' && window.__ciWall", 90_000);

  let front = memoryOf(processes);
  for (let step = 1; step <= 80; step++) {
    const atTheEnd = await page.run(
      "(() => { const wall = document.getElementById('ci-wall'); if (!wall) return true; wall.scrollTop += innerHeight * 0.8; return wall.scrollTop + wall.clientHeight >= wall.scrollHeight - 2; })()",
    );
    await sleep(250);
    if (step % 5 && !atTheEnd) continue;
    const now = memoryOf(processes);
    if (!(now.total <= front.total)) front = now;
    if (atTheEnd) break;
  }
  const shown = await page.run("[...document.querySelectorAll('#ci-wall img')].filter((photo) => photo.complete && photo.naturalWidth === 640).length");
  check(
    `with ${PHOTOS} photos on the page the app uses less than half the memory Google Play allows`,
    wall === "ready" && shown > PHOTOS * 0.9 && processes.length > 1 && front.total < LIMIT.front / 2,
    `${front.text} at most, limit ${LIMIT.front} MB; ${shown} photos shown${wall === "ready" ? "" : ` (${wall ?? "never drawn"})`}`,
  );

  sh("input keyevent KEYCODE_HOME");
  const left = await waitUntil(() => !focusedWindow().includes(PKG), 10_000);
  await sleep(15_000);
  const away = memoryOf(processes);
  if (appPid() !== page.pid) note("memory in the background", "not measured: the app was closed before the 15 seconds were over");
  else
    check(
      "and less than half in the background, that page left open",
      left && processes.length > 1 && away.total < LIMIT.away / 2 && away.bitmapsAtMost < LIMIT.bitmapsAway,
      `${away.text} after 15 seconds, limit ${LIMIT.away} MB; Android bitmaps ${Math.round(away.bitmapsAtMost)} MB at most, limit ${LIMIT.bitmapsAway} MB`,
    );
  launch();
  await waitUntil(() => focusedWindow().includes(PKG), 10_000);
  const after = await pageAfter(page, "the time in the background");
  await after.run("(() => { const wall = document.getElementById('ci-wall'); wall?.querySelectorAll('img').forEach((photo) => URL.revokeObjectURL(photo.src)); wall?.remove(); return true; })()");
  return after;
}

// ---------- the run ----------
let page = null;
try {
  adb(["wait-for-device"]);
  const sdk = sh("getprop ro.build.version.sdk").trim();
  const release = sh("getprop ro.build.version.release").trim();
  const size = /(\d+)x(\d+)/.exec(sh("wm size")) ?? [];
  const screen = { width: Number(size[1]), height: Number(size[2]), density: Number(/(\d+)/.exec(sh("wm density"))?.[1]) };
  const webview = /Current WebView package[^:]*:\s*\(([^,]+),\s*([^)]+)\)/.exec(sh("dumpsys webviewupdate"));
  note("device", `Android ${release} (API ${sdk}), ${screen.width}x${screen.height} at ${screen.density} dpi, WebView ${webview ? `${webview[2]} (${webview[1]})` : "unknown"}`);

  // The soft keyboard must open although the emulator has a hardware one.
  sh("settings put secure show_ime_with_hard_keyboard 1");
  // Ask Android not to show "isn't responding" dialogs at all (the helper
  // above closes any that still come).
  sh("settings put global hide_error_dialogs 1");
  sh("cmd uimode night no");

  // "Boot completed" comes before the system can install anything (on the
  // Android 17 image the first install failed inside the package
  // manager): wait for it, then give the install a few tries.
  await waitUntil(
    () => sh("getprop sys.boot_completed").trim() === "1" && /^package:/m.test(sh("pm path android")) && /package:/.test(sh("pm list packages com.android.shell")),
    120_000,
    2000,
  );
  // (Without "-g", which would hand the app every permission: the position
  // has to be asked for, as on a person's phone.)
  const firstInstall = (() => {
    try {
      return adb(["install", "-r", apk]);
    } catch (error) {
      return `${error.stdout ?? ""}${error.stderr ?? ""}`;
    }
  })();
  let installed = firstInstall;
  for (let attempt = 2; attempt <= 6 && !/Success/.test(installed); attempt++) {
    console.log(`install, try ${attempt - 1}: ${installed.trim().split("\n")[0]}`);
    await sleep(10_000);
    try {
      installed = adb(["install", "-r", apk]);
    } catch (error) {
      installed = `${error.stdout ?? ""}${error.stderr ?? ""}` || String(error.message);
    }
  }
  // The reason is on the line that says Failure or Exception and the few
  // after it.
  const installLines = installed.split("\n").map((line) => line.trim()).filter(Boolean);
  const reasonAt = Math.max(0, installLines.findIndex((line) => /Success|Failure|Exception|Error/i.test(line)));
  const installDetail = installLines.slice(reasonAt, reasonAt + 5).join(" | ").slice(0, 600);
  if (!check("the app installs", /Success/.test(installed), installDetail)) throw new Error("install failed");
  const current = sh("am get-current-user").trim();
  if (/^\d+$/.test(current)) foregroundUser = current;
  note("users and the installed app", packageState());

  // A freshly booted emulator says "boot completed" before its network is
  // up: the first run opened the app straight into its offline page. Wait
  // until Android itself has validated the connection.
  const online = await waitUntil(() => /Capabilities:[^\n]*\bVALIDATED\b/.test(sh("dumpsys connectivity")), 120_000, 2000);
  note("network", online ? "validated before the first launch" : "NOT validated after 2 minutes: the launch may end on the offline page");
  // "Validated" is not enough: the emulator's lookup of a name it has
  // never resolved can still fail for some seconds (three runs opened on
  // the offline page with net::ERR_NAME_NOT_RESOLVED). Wait for the name.
  const lookup = () => /^PING \S+ \([0-9a-f.:]+\)/m.test(sh("ping -c 1 -W 2 linette.app"));
  let resolves = await waitUntil(lookup, 90_000, 2000);
  note("name lookup", resolves ? "linette.app resolves before the first launch" : "linette.app did NOT resolve within 90 seconds");
  if (!resolves) {
    // One emulator in eighteen never got there (2027-01-01), and every check
    // after that failed on the offline page. Connect once more, then stop
    // with a plain word.
    sh("cmd connectivity airplane-mode enable");
    await sleep(3000);
    sh("cmd connectivity airplane-mode disable");
    resolves = await waitUntil(lookup, 90_000, 2000);
    note("name lookup, after airplane mode on and off", resolves ? "linette.app resolves" : "still nothing");
    if (!resolves) throw new Error("this emulator has no working network, so nothing about the app could be checked: run the workflow again");
  }

  // Let the home screen come up and settle before the app is started.
  await waitUntil(() => /launcher/i.test(focusedWindow()), 90_000, 2000);
  await dismissSystemDialogs();

  // --- 1. Cold start: what the first seconds look like ---
  sh("logcat -c");
  sh(`am force-stop ${PKG}`);
  const started = Date.now();
  const startOutput = launch();
  const frames = [];
  for (let i = 0; i < 9; i++) {
    // A frame counts once the app's own window (launch screen included) is
    // the one in front BEFORE it is taken: asked afterwards, the first frame
    // could still be the home screen, with the app's window opening over it
    // (brightness 102 on a fast machine, taken for a flash on 2027-01-01).
    const app = focusedWindow().includes(PKG);
    const png = capture(i === 1 ? "01-launch-first-second" : null);
    frames.push({ at: ((Date.now() - started) / 1000).toFixed(1), light: brightness(png), app });
    await sleep(250);
  }
  note(
    "launch frames (seconds: brightness 0-255, * = the app is in front)",
    frames.map((f) => `${f.at}s:${f.light}${f.app ? "*" : ""}`).join(" "),
  );
  const running = appPid() !== null;
  check("the app starts and stays up", running && !/Error|Exception/.test(startOutput), startOutput.trim().split("\n").pop());
  if (!running) {
    note("why the app is not running", whyTheAppDied());
    note("users and the installed app, after the failed start", packageState());
    note("what Android says about starting it", sh(`am start -W --user ${foregroundUser} -n ${ACTIVITY}`).replace(/\s+/g, " ").trim().slice(0, 400));
    // A control, to tell the app from the emulator: can this Android start
    // one of its own apps and stay up? ("Can't find service" means the
    // system itself restarted.)
    const servicesUp = () => /^package:/m.test(sh("pm path android"));
    await waitUntil(servicesUp, 90_000, 3000);
    note("what crashed in Android itself", systemCrash());
    sh("am force-stop com.android.settings");
    const settings = sh("am start -W -n com.android.settings/.Settings").replace(/\s+/g, " ").trim();
    await sleep(6000);
    note(
      "control: Android's own Settings app on this emulator",
      `${/Status: ok/.test(settings) && servicesUp() ? "starts and the system stays up" : "does NOT start cleanly, so the emulator is at fault, not the app"} (${settings.slice(0, 220)}; Settings running: ${/^\d+/.test(sh("pidof com.android.settings").trim()) ? "yes" : "no"}; system services after 6 s: ${servicesUp() ? "up" : "down"})`,
    );
    throw new Error("the app's process ended during its first seconds");
  }
  // The phone is in light mode. The system launch screen, then the site's
  // own, are both black: a bright frame of the app in its first seconds
  // would be an empty white window between them. White measures 233 to 250,
  // the launch screens 3 to 20; the home screen around a window that is still
  // opening gives something in between. (Not with "position": a WebView that
  // old draws the site without its styles, black launch screen included.)
  const early = frames.filter((f) => f.app && f.light >= 0).slice(0, 3);
  if (only === "position") note("launch flash", "not checked on this Android");
  else if (early.length === 0) note("launch flash", "not checked: no screenshot of the app's first seconds on this emulator");
  else check("no white flash in the first frames of a launch", early.every((f) => f.light < 170), early.map((f) => `${f.at}s:${f.light}`).join(" "));

  if (only === "position") {
    page = await connect();
    // Any page of the site will do. The offline page (no network yet) has a
    // link back to it.
    const onSite = `location.origin === ${JSON.stringify(SITE)} && document.readyState === "complete"`;
    for (let attempt = 0; attempt < 6 && !(await waitFor(page, onSite, attempt ? 15_000 : 60_000)); attempt++) {
      await page.run("(document.querySelector('a[lang=en]') || document.querySelector('a')).click()").catch(() => {});
    }
    // On a WebView that old Capacitor fetches the page itself, follows the
    // redirect to /launch and hands it over under the address "/".
    const shown = await page
      .run(
        `({ address: location.href, title: document.title, words: document.body.innerText.trim().replace(/\\s+/g, " ").slice(0, 90), canvas: getComputedStyle(document.body).backgroundColor, readsLayers: "CSSLayerBlockRule" in window, browser: navigator.userAgent.replace(/^.*(Chrome\\/\\S+).*$/, "$1") })`,
      )
      .catch((e) => e.message);
    note("the page and its browser", JSON.stringify(shown));
    await checkPosition(page, Number(sdk));
    finish();
  }

  // --- 2. The site inside the app ---
  page = await connect();
  const onLaunchPage = `location.origin === ${JSON.stringify(SITE)} && location.pathname === "/launch" && document.readyState === "complete"`;
  let landed = await waitFor(page, onLaunchPage, 60_000);
  // What the app itself logged about the first page (MainActivity).
  const appLog = sh("logcat -d -s Linette:V")
    .split("\n")
    .filter((line) => /Linette\s*:/.test(line))
    .map((line) => line.replace(/^.*?Linette\s*:\s*/, "").trim())
    .slice(0, 8)
    .join(" / ");
  note("what the app logged during its first launch", appLog || "nothing");
  check(
    "the first launch reaches the site's launch page by itself (signed out)",
    landed,
    await page.run("location.href").catch((e) => e.message),
  );
  // If the launch ended on the offline page, carry on from there so the
  // rest still gets checked.
  for (let attempt = 0; attempt < 6 && !landed; attempt++) {
    await page.run("(document.querySelector('a[lang=en]') || document.querySelector('a')).click()").catch(() => {});
    landed = await waitFor(page, onLaunchPage, 15_000);
  }
  if (!landed) throw new Error("the site never loaded inside the app");

  const userAgent = await page.run("navigator.userAgent");
  const chrome = Number(/Chrome\/(\d+)\./.exec(userAgent)?.[1] ?? 0);
  check("the user agent carries the app's mark", /LinetteAndroid\/\d+/.test(userAgent), userAgent);

  const bridge = await page.run(
    "({ native: typeof Capacitor === 'object' && Capacitor.isNativePlatform(), platform: typeof Capacitor === 'object' ? Capacitor.getPlatform() : null, plugins: typeof Capacitor === 'object' ? Object.keys(Capacitor.Plugins || {}).sort() : [] })",
  );
  check(
    "the native bridge and its plugins reach the page",
    bridge.native && bridge.platform === "android" && ["App", "Filesystem", "Purchases", "Share", "SystemBars"].every((name) => bridge.plugins.includes(name)),
    `${bridge.platform}: ${bridge.plugins.join(", ")}`,
  );

  // The site's own part ships with the web deploy, which can land a few
  // minutes after this workflow starts: reload until it is there.
  let siteReady = false;
  for (let attempt = 0; attempt < 16 && !siteReady; attempt++) {
    siteReady = Boolean(await waitFor(page, "document.documentElement.getAttribute('data-shell') === 'android'", attempt ? 5000 : 3000));
    if (!siteReady) {
      await sleep(15_000);
      await page.send("Page.reload").catch(() => {});
      await waitFor(page, "document.readyState === 'complete'", 30_000);
    }
  }
  check("the site knows it runs inside the app (data-shell)", siteReady);

  await waitFor(page, splashGone, 30_000);
  await sleep(800);
  capture("02-launch-light");

  const layout = await page.run(`(() => {
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;top:0;left:0;visibility:hidden;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)";
    document.body.appendChild(probe);
    const style = getComputedStyle(probe);
    const root = getComputedStyle(document.documentElement);
    const out = {
      envTop: parseFloat(style.paddingTop) || 0,
      envBottom: parseFloat(style.paddingBottom) || 0,
      varTop: root.getPropertyValue("--safe-area-inset-top").trim(),
      varBottom: root.getPropertyValue("--safe-area-inset-bottom").trim(),
      width: innerWidth,
      height: innerHeight,
      ratio: devicePixelRatio,
      darkPhone: matchMedia("(prefers-color-scheme: dark)").matches,
      darkPage: document.documentElement.classList.contains("dark"),
    };
    probe.remove();
    return out;
  })()`);
  const pageHeightPx = Math.round(layout.height * layout.ratio);
  note(
    "layout",
    `page ${layout.width}x${layout.height} css px (x${layout.ratio} = ${pageHeightPx}px of ${screen.height}px), env top ${layout.envTop}px bottom ${layout.envBottom}px, Capacitor vars top ${layout.varTop || "none"} bottom ${layout.varBottom || "none"}`,
  );
  if (chrome >= 140) {
    // Edge to edge: the page fills the screen and is told where the bars are.
    check("the page draws edge to edge and knows the system bar insets", pageHeightPx >= screen.height - 8 && layout.envTop > 0, `env top ${layout.envTop}px`);
  } else {
    // Older WebView: Capacitor pads the page away from the bars instead.
    check("the page is padded clear of the system bars (WebView older than 140)", pageHeightPx < screen.height - 40 && layout.envTop === 0, `${pageHeightPx}px of ${screen.height}px`);
  }
  check("light phone, light page", !layout.darkPhone && !layout.darkPage);

  // --- 3. The sign-in page: Google's button opens a Chrome tab in the app ---
  if (siteReady) {
    await dismissSystemDialogs();
    await page.run("document.querySelector('a[href=\"/login\"]').click()");
    check("a link opens the sign-in page", await waitFor(page, "location.pathname === '/login' && !!document.querySelector('input[type=email]')", 30_000));
    await sleep(600);
    // The app's button appears once the page has hydrated (it checks for the browser plugin).
    await waitFor(page, "[...document.querySelectorAll('button')].some((b) => /Google/.test(b.textContent) && b.offsetParent !== null)", 10_000);
    const signIn = await page.run(`(() => {
      const shown = (el) => !!el && el.offsetParent !== null;
      // The website's own Google button is in the page too, hidden in the app
      // (.web-only): look at every Google button, the app's must be visible.
      const google = [...document.querySelectorAll("button")].filter((b) => /Google/.test(b.textContent));
      const hint = [...document.querySelectorAll("p")].find((p) => /Account created with Google|Compte créé avec Google/.test(p.textContent));
      return { google: google.length ? google.some(shown) : "missing", hint: shown(hint), email: shown(document.querySelector("input[type=email]")) };
    })()`);
    // Since the browser plugin is in the app (Google's sign-in in a Chrome
    // tab, src/lib/app-google-sign-in.ts): the button shows and the line
    // that sends Google accounts to "Forgot password" doesn't.
    check("Google's button shows in the app, the email form too, no password hint", signIn.google === true && !signIn.hint && signIn.email, JSON.stringify(signIn));
    capture("03-sign-in");

    // --- 4. The keyboard must not cover the field being typed in ---
    await page.run("document.querySelector('input[type=email]').scrollIntoView({ block: 'center' })");
    const box = await page.run("(() => { const r = document.querySelector('input[type=email]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
    await dismissSystemDialogs();
    // A real tap needs screen pixels: ask Android where the WebView sits
    // (on an old WebView the page starts below the status bar).
    const tree = sh("uiautomator dump /sdcard/ci-ui.xml >/dev/null 2>&1; cat /sdcard/ci-ui.xml");
    const bounds = /class="android\.webkit\.WebView"[^>]*?bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(tree);
    const before = await page.run("visualViewport.height");
    let focused = null;
    if (bounds) {
      sh(`input tap ${Number(bounds[1]) + Math.round(box.x * layout.ratio)} ${Number(bounds[2]) + Math.round(box.y * layout.ratio)}`);
      focused = await waitFor(page, "document.activeElement && document.activeElement.type === 'email'", 5000);
    }
    if (!focused) {
      // Same tap through the WebView's own input pipeline.
      const point = { x: Math.round(box.x), y: Math.round(box.y) };
      await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] }).catch(() => {});
      await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }).catch(() => {});
      focused = await waitFor(page, "document.activeElement && document.activeElement.type === 'email'", 5000);
    }
    const keyboardUp = focused && (await waitUntil(() => /mInputShown=true/.test(sh("dumpsys input_method | grep mInputShown")), 8000));
    if (keyboardUp) {
      await sleep(1200);
      // The page shrinks when the keyboard's slide-in ends, which can take
      // more than the second above on a busy runner: wait for it, up to 8 s.
      await waitFor(page, `visualViewport.height < ${before} - 100`, 8000);
      await sleep(400);
      const after = await page.run("(() => { const r = document.activeElement.getBoundingClientRect(); return { viewport: visualViewport.height, fieldBottom: r.bottom, fieldTop: r.top }; })()");
      capture("04-keyboard");
      // What Android itself says, for the day the page does not shrink:
      // where the WebView sits with the keyboard up, and the window's mode.
      const withKeyboard = sh("uiautomator dump /sdcard/ci-ui-ime.xml >/dev/null 2>&1; cat /sdcard/ci-ui-ime.xml");
      const webViewNow = /class="android\.webkit\.WebView"[^>]*?bounds="(\[\d+,\d+\]\[\d+,\d+\])"/.exec(withKeyboard);
      const softInput = sh("dumpsys window windows | grep -m 3 -iE 'softInputMode|sim='").replace(/\s+/g, " ");
      note(
        "keyboard",
        `WebView ${bounds ? `[${bounds[1]},${bounds[2]}][${bounds[3]},${bounds[4]}]` : "?"} -> ${webViewNow ? webViewNow[1] : "?"}; ${softInput.slice(0, 300)}`,
      );
      check(
        "with the keyboard open the page shrinks and the field stays in view",
        after.viewport < before - 100 && after.fieldTop >= 0 && after.fieldBottom <= after.viewport + 1,
        `page ${before}px -> ${after.viewport}px, field ${Math.round(after.fieldTop)}-${Math.round(after.fieldBottom)}px`,
      );
      sh("input keyevent KEYCODE_BACK"); // closes the keyboard only
      await waitUntil(() => !/mInputShown=true/.test(sh("dumpsys input_method | grep mInputShown")), 5000);
    } else {
      note("keyboard", `not checked: ${focused ? "the emulator did not open its keyboard" : "the tap did not reach the email field"}`);
    }

    // --- 5. Back ---
    // Leave the field first: with a keyboard up, Back would only close it.
    await dismissSystemDialogs();
    await page.run("document.activeElement && document.activeElement.blur()").catch(() => {});
    await sleep(800);
    await page.run("window.__ciSamePage = true");
    sh("input keyevent KEYCODE_BACK");
    check("Back returns to the page before", await waitUntil(async () => (await pagePath(page)) === "/launch", 10_000), await pagePath(page));
    sh("input keyevent KEYCODE_BACK");
    const left = await waitUntil(() => !focusedWindow().includes(PKG), 10_000);
    check("Back on the first page puts the app in the background, still running", left && appPid() !== null, focusedWindow());
    // For reading the launch frames above: what the home screen measures.
    if (left) {
      await sleep(700);
      note("home screen brightness", brightness(capture(null)));
    }
    launch();
    const returned = await waitUntil(() => focusedWindow().includes(PKG), 10_000);
    check(
      "it comes back where it was, without reloading",
      returned && (await page.run("window.__ciSamePage === true && location.pathname === '/launch'").catch(() => false)),
    );
  }

  // --- 6. Cookies survive the app being closed (the session is a cookie) ---
  const stamp = `ci${Date.now()}`;
  await page.run(`document.cookie = "ci_probe=${stamp}; path=/; max-age=900; secure; samesite=lax"`);
  // The app writes its cookies to disk when Android pauses it
  // (MainActivity.onPause). Nobody can close an app before that, but this
  // script can: a fixed 1.5 s after Home was too short on a slow machine. So
  // wait for Android's own word, then close the app at once. (320 rounds on
  // 2027-01-01: 290 of 290 cookies kept once paused, 6 of 9 lost before.)
  const home = Number(sh("date +%s.%N; input keyevent KEYCODE_HOME").split("\n")[0]);
  const lastPause = () => Number(/^\s*(\d+\.\d+)/.exec(sh("logcat -d -b events -v epoch | grep wm_on_paused_called | grep app.linette.MainActivity | tail -n 1"))?.[1] ?? 0);
  const paused = await waitUntil(() => lastPause() > home, 20_000, 250);
  sh(`am force-stop ${PKG}`);
  page.close();
  await sleep(500);
  launch();
  page = await connect();
  await waitFor(page, `location.origin === ${JSON.stringify(SITE)} && document.readyState === "complete"`, 60_000);
  const kept = await page.run(`document.cookie.includes("ci_probe=${stamp}")`);
  check(
    "a cookie set right before the app was closed is still there at the next launch",
    paused && kept,
    paused ? "closed as soon as Android had paused the app" : "Android did not pause the app within 20 seconds of Home",
  );
  await page.run('document.cookie = "ci_probe=; path=/; max-age=0; secure; samesite=lax"');
  await waitFor(page, splashGone, 30_000);

  // --- 6b. "Use my location" for the weather ---
  await checkPosition(page, Number(sdk));

  await dismissSystemDialogs();

  // --- 7. Sharing a file: the app's cache folder to Android's share sheet ---
  const written = await page.run(
    "Capacitor.Plugins.Filesystem.writeFile({ path: 'shared/ci-check.txt', data: btoa('Linette emulator check'), directory: 'CACHE', recursive: true }).then((r) => r.uri, (e) => 'error: ' + (e && e.message))",
  );
  check("a file can be written to the app's cache folder", /^file:\/\/.*\/cache\/shared\/ci-check\.txt$/.test(written), written);
  await page.run(
    `window.__ciShare = "pending"; Capacitor.Plugins.Share.share({ files: [${JSON.stringify(written)}] }).then(() => { window.__ciShare = "resolved"; }, (e) => { window.__ciShare = "rejected: " + (e && e.message); }); true`,
  );
  const sheet = await waitUntil(() => /Chooser|intentresolver|ResolverActivity/i.test(focusedWindow()), 12_000);
  await sleep(1000);
  capture("05-share-sheet");
  check("Android's share sheet opens for that file", sheet, focusedWindow());
  sh("input keyevent KEYCODE_BACK");
  await waitUntil(() => focusedWindow().includes(PKG), 8000);
  page = await pageAfter(page, "the share sheet");
  note("share promise after the sheet was closed", await waitFor(page, "window.__ciShare !== 'pending' && window.__ciShare", 6000) ?? "still pending");

  // --- 7b. Photo fields: adding a piece starts with one ---
  // The site's fields are <input type="file" accept="image/*">, with
  // capture="environment" for the camera and "multiple" for the gallery.
  // The same two are created here (signed out, the real ones are behind
  // the sign-in) and clicked: Android must open its picker, and the
  // camera app for the capture one (which needs the <queries> entry in
  // the manifest, or the app can't see that a camera app exists).
  for (const field of [
    { name: "a photo field opens Android's picker", capture: false, opens: /documentsui|photopicker|providers\.media|Chooser|intentresolver/i },
    { name: "a camera field opens the camera app", capture: true, opens: /camera|permissioncontroller/i },
  ]) {
    await dismissSystemDialogs();
    await page.run(`(() => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      ${field.capture ? 'input.setAttribute("capture", "environment");' : "input.multiple = true;"}
      input.style.cssText = "position:fixed;left:0;top:0;opacity:0";
      document.body.appendChild(input);
      input.click();
      setTimeout(() => input.remove(), 4000);
      return true;
    })()`);
    const leftApp = () => !/mCurrentFocus=Window\{[^}]*app\.linette\//.test(focusedWindow());
    const opened = await waitUntil(() => leftApp() && field.opens.test(focusedWindow()), 12_000);
    check(field.name, opened, focusedWindow());
    for (let i = 0; i < 4 && leftApp(); i++) {
      sh("input keyevent KEYCODE_BACK");
      await sleep(1200);
    }
    if (leftApp()) {
      launch();
      await waitUntil(() => !leftApp(), 8000);
    }
    page = await pageAfter(page, field.capture ? "the camera app" : "the photo picker");
  }

  // --- 7c. Purchases: RevenueCat's code after R8 ---
  // The paywall is behind the sign-in, and a purchase needs Google Play. What
  // can be seen here is that the library starts, talks to its server and
  // reads the answer: with a made-up key the server refuses, and the plugin
  // must say so in its own terms (error 11, invalid credentials). No
  // project of ours is touched.
  await dismissSystemDialogs();
  await page.run(`window.__ciPurchases = null; (async () => {
    const { Purchases } = Capacitor.Plugins;
    const say = (e) => "error " + (e && e.code) + ": " + (e && e.message);
    const out = {};
    try {
      await Purchases.configure({ apiKey: "goog_madeUpKeyForTheEmulatorCheck", appUserID: "emulator-check" });
      out.started = (await Purchases.isConfigured()).isConfigured;
    } catch (e) { out.started = say(e); }
    out.customer = await Purchases.getCustomerInfo().then(() => "answered", say);
    out.prices = await Purchases.getOfferings().then(() => "answered", say);
    window.__ciPurchases = out;
  })(); true`);
  const purchases = await waitFor(page, "window.__ciPurchases", 60_000);
  check(
    "the purchases library starts, reaches its server and reads the refusal",
    purchases?.started === true && /^error 11:/.test(purchases.customer) && /^error 11:/.test(purchases.prices),
    JSON.stringify(purchases ?? "no answer"),
  );

  // --- 7d. The Chrome tab Google's sign-in opens in ---
  const hasChrome = /^package:/m.test(sh("pm path com.android.chrome"));
  const openTab = async () => {
    await page.run(
      `window.__ciTab = "asked"; Capacitor.Plugins.Browser.addListener("browserFinished", () => { window.__ciTab = "closed"; }); Capacitor.Plugins.Browser.open({ url: ${JSON.stringify(`${SITE}/privacy`)} }).catch((e) => { window.__ciTab = "error: " + (e && e.message); }); true`,
    );
    return waitUntil(() => /mCurrentFocus=Window\{[^}]*com\.android\.chrome/.test(focusedWindow()), 25_000);
  };
  if (hasChrome) {
    const tab = await openTab();
    check("the tab for Google's sign-in opens over the app", tab, focusedWindow());
    // (A Chrome that never ran shows its welcome screens first: Back leaves
    // them, and the tab with them.)
    for (let i = 0; i < 4 && !focusedWindow().includes(`${PKG}/`); i++) {
      sh("input keyevent KEYCODE_BACK");
      await sleep(1500);
    }
    if (!focusedWindow().includes(`${PKG}/`)) launch();
    await waitUntil(() => focusedWindow().includes(`${PKG}/`), 8000);
    const asker = page;
    page = await pageAfter(page, "the Chrome tab");
    if (page === asker) note("what the page heard about the tab", (await waitFor(page, "window.__ciTab !== 'asked' && window.__ciTab", 6000)) ?? "nothing");
  } else note("the tab for Google's sign-in", "not checked: this Android has no Chrome");

  // --- 7e. Memory, as Google Play counts it ---
  await dismissSystemDialogs();
  page = await checkMemory(page);
  await dismissSystemDialogs();

  // --- 8. Dark mode follows the phone while the app is open ---
  sh("cmd uimode night yes");
  const wentDark = await waitFor(page, "matchMedia('(prefers-color-scheme: dark)').matches && document.documentElement.classList.contains('dark')", 15_000);
  await sleep(1200);
  const darkFrame = capture("06-launch-dark");
  check("switching the phone to dark turns the open page dark", wentDark, `frame brightness ${brightness(darkFrame)}`);
  // The clock and icons must contrast with what is behind them. Android's
  // own record of the focused window says which colour they have.
  // (The line lists the "light bar" flags and is missing or empty when
  // there are none, so the dump is only trusted if it is the real one.)
  const barIcons = () => {
    const dump = sh("dumpsys window");
    if (!/mCurrentFocus/.test(dump)) return null;
    return /mLastAppearance=[^\n]*LIGHT_STATUS_BARS/.test(dump) ? "dark" : "light";
  };
  if (barIcons() === null) note("status bar icons", "not readable on this Android version");
  else check("in dark mode the status bar icons are light", await waitUntil(() => barIcons() === "light", 6000), `icons: ${barIcons()}`);
  sh("cmd uimode night no");
  const wentLight = await waitFor(page, "!matchMedia('(prefers-color-scheme: dark)').matches && !document.documentElement.classList.contains('dark')", 15_000);
  check("and back to light", wentLight);
  if (barIcons() !== null) check("in light mode they are dark", await waitUntil(() => barIcons() === "dark", 6000), `icons: ${barIcons()}`);

  // --- 8b. The way back from Google's sign-in (a Chrome tab) ---
  // In the app Google's sign-in opens in a Chrome tab; Supabase returns to
  // linette.app/auth/app-return, which hands app.linette://auth/callback?code=…
  // to this package only (AuthReturnActivity,
  // src/lib/app-google-sign-in.ts). The emulator has no Google account, so
  // the link is sent by hand with a made-up code: the app already open must
  // take it (no second copy of the app on top), and the site must try the
  // code, which fails and lands on the sign-in page with its error line.
  await dismissSystemDialogs();
  const sendReturnLink = (code) => sh(`am start --user ${foregroundUser} -a android.intent.action.VIEW -d 'app.linette://auth/callback?code=${code}&next=%2F'`);
  const codeTried = "location.pathname === '/login' && new URLSearchParams(location.search).has('error') && !!document.querySelector('p.auth-error[role=alert]')";
  const copiesOfTheApp = () =>
    new Set([...sh("dumpsys activity activities").matchAll(/ActivityRecord\{(\w+) [^}]*app\.linette\/\.MainActivity/g)].map((m) => m[1])).size;
  const pidBeforeReturn = appPid();
  const returnStart = sendReturnLink("ci-made-up-code");
  note("what Android answered to the return link", returnStart.replace(/\s+/g, " ").trim().slice(0, 300));
  const tried = await waitFor(page, codeTried, 30_000);
  capture("06b-sign-in-return");
  check(
    "the return link from Google's sign-in reaches the open app, which tries the code on the site",
    Boolean(tried) && appPid() === pidBeforeReturn,
    await page.run("location.href").catch((e) => e.message),
  );
  check("the return link opens no second copy of the app", copiesOfTheApp() === 1, `${copiesOfTheApp()} MainActivity record(s)`);

  // --- 8c. The same way back to an app that was closed meanwhile ---
  // Chrome covers the app while the person is at Google, and a phone short of
  // memory closes covered apps. The link then has to start the app again and
  // still reach the site, once: Capacitor keeps it until the new page asks
  // (native-shell.tsx). The cookie that proves this app started the sign-in
  // has to be on disk by then (MainActivity.onPause writes it when the tab
  // opens), or Supabase refuses the code.
  const returnToClosedApp = async (name, code, closed, pidBefore) => {
    page.close();
    sendReturnLink(code);
    page = await connect();
    const triedToo = Boolean(await waitFor(page, codeTried, 45_000));
    const cookieKept = await page.run(`document.cookie.includes("ci_verifier=${stamp}")`).catch(() => false);
    // The link stays with an app it started: no page may send it a second time.
    await page.run("window.__ciStays = true").catch(() => {});
    await sleep(3000);
    const stays = await page.run("window.__ciStays === true").catch(() => false);
    capture(`06c-${code}`);
    check(
      name,
      closed && triedToo && cookieKept && stays && copiesOfTheApp() === 1,
      `${await page.run("location.href").catch((e) => e.message)}${stays ? "" : " (did not stay)"}; cookie from before ${cookieKept ? "kept" : "LOST"}; ${copiesOfTheApp()} MainActivity record(s); ${closed ? await howItEnded(pidBefore) : "the app was NOT closed"}`,
    );
  };
  if (hasChrome) {
    await dismissSystemDialogs();
    await page.run(`document.cookie = "ci_verifier=${stamp}; path=/; max-age=900; secure; samesite=lax"`);
    const covered = await openTab();
    const pidUnderChrome = appPid();
    // ("am kill" only takes an app Android itself would close now: covered,
    // and its state saved.)
    const closed = await waitUntil(
      () => {
        sh(`am kill --user ${foregroundUser} ${PKG}`);
        return appPid() !== pidUnderChrome;
      },
      30_000,
      1000,
    );
    await returnToClosedApp("the return link also works when Android closed the app under Chrome", "closed-under-chrome", covered && closed, pidUnderChrome);
    const pidBeforeStop = appPid();
    sh(`am force-stop ${PKG}`);
    const stopped = await waitUntil(() => !appPid(), 10_000);
    await returnToClosedApp("and when the app was not running at all", "not-running", stopped, pidBeforeStop);
    // That link stays with the app's screen: when Android closes the app in
    // the background and the person comes back to it, the app starts with the
    // old link again. Its code is used up, so the site must leave it alone and
    // open on its first page (withReturnLink in src/lib/app-google-sign-in.ts).
    const pidOfTheLink = appPid();
    sh("input keyevent KEYCODE_HOME");
    await waitUntil(() => !focusedWindow().includes(PKG), 10_000);
    // The list behind the recent apps screen, read from Android itself: the
    // screen covers it with a lesson the first time it opens.
    const recentApps = sh("dumpsys activity recents").split("Visible recent tasks")[1] ?? "";
    const listed = [...recentApps.matchAll(/cmp=app\.linette\/[\w.]+/g)].map((m) => m[0]);
    check(
      "an app that a return link started is in the recent apps, once",
      listed.length === 1,
      `${listed.length} time(s)${listed.length === 1 ? "" : `: ${recentApps.replace(/\s+/g, " ").slice(0, 500) || "no list of recent apps in Android's answer"}`}`,
    );
    const closedAgain = await waitUntil(
      () => {
        sh(`am kill --user ${foregroundUser} ${PKG}`);
        return appPid() !== pidOfTheLink;
      },
      30_000,
      1000,
    );
    page.close();
    // As a tap on its icon does (after launch() Android hands no link over).
    sh(`monkey -p ${PKG} -c android.intent.category.LAUNCHER 1`);
    page = await connect();
    await waitFor(page, `location.origin === ${JSON.stringify(SITE)} && document.readyState === "complete"`, 60_000);
    const handedOver = await page.run("Capacitor.Plugins.App.getLaunchUrl().then((l) => (l && l.url) || 'none')").catch((e) => e.message);
    await sleep(3000);
    check(
      "an old return link is not used again when Android reopens the app",
      closedAgain && (await pagePath(page)) === "/launch",
      `${await page.run("location.href").catch((e) => e.message)}; the link Android handed over: ${handedOver}; ${closedAgain ? await howItEnded(pidOfTheLink) : "the app was NOT closed"}`,
    );
  }

  // --- 9. No connection: the page that ships inside the app ---
  sh(`am force-stop ${PKG}`);
  page.close();
  const airplane = sh("cmd connectivity airplane-mode enable");
  if (/Exception|Unknown|not found/i.test(airplane)) sh("svc wifi disable; svc data disable");
  await sleep(3000);
  launch();
  page = await connect();
  const offline = await waitFor(page, "/can't be reached|Impossible de joindre/.test(document.body ? document.body.innerText : '')", 60_000);
  await sleep(500);
  capture("07-offline");
  check("without a connection the app shows its own offline page", offline, await page.run("location.href").catch((e) => e.message));
  sh("cmd connectivity airplane-mode disable; svc wifi enable; svc data enable");
  let back = false;
  for (let attempt = 0; attempt < 8 && !back; attempt++) {
    await sleep(8000);
    await page.run("(document.querySelector('a[lang=en]') || document.querySelector('a')).click()").catch(() => {});
    back = Boolean(await waitFor(page, `location.pathname === "/launch" && !!document.documentElement.getAttribute("data-locale")`, 12_000));
  }
  check("Try again loads the site once the connection is back", back, await page.run("location.href").catch((e) => e.message));
  // The offline page must not be left behind the site: Back on the first
  // page has to leave the app, not return to "can't be reached".
  if (back) {
    await dismissSystemDialogs();
    await waitFor(page, "document.readyState === 'complete'", 20_000);
    await sleep(2500);
    sh("input keyevent KEYCODE_BACK");
    const gone = await waitUntil(() => !focusedWindow().includes(PKG), 10_000);
    check("after the offline page, Back on the site's first page leaves the app", gone, gone ? "" : await page.run("location.href").catch((e) => e.message));
  }
} catch (error) {
  check("the check ran to the end", false, error?.stack?.split("\n").slice(0, 3).join(" | ") ?? String(error));
  if (page) note("the app where it stopped", `${appPid() === page.pid ? "still the same process" : `its process ended: ${await howItEnded(page.pid)}`}; page ${page.gone ? "gone" : "connected"}; ${focusedWindow()}`);
  try {
    capture("99-where-it-stopped");
  } catch {}
}
finish();

// ---------- report ----------
/** Writes the report and ends the run. */
function finish() {
  page?.close();
  try {
    fs.writeFileSync(path.join(outDir, "logcat.txt"), adb(["logcat", "-d", "-t", "3000"]));
  } catch {}
  if (closedDialogs.length) note("system dialogs closed during the run (\"isn't responding\")", closedDialogs.join(", "));
  const failed = results.filter((r) => r.ok === false);
  const crash = failed.length ? sh("logcat -d -b crash -t 40").trim() : "";
  const lines = results.map((r) => `${r.ok === null ? "note" : r.ok ? "ok  " : "FAIL"}  ${r.name}${r.detail ? `: ${r.detail}` : ""}`);
  fs.writeFileSync(path.join(outDir, "report.txt"), `${lines.join("\n")}\n${crash ? `\n--- crash log ---\n${crash}\n` : ""}`);
  const escape = (text) => text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const passed = results.filter((r) => r.ok === true).length;
  // GitHub cuts an annotation after 4,096 characters: the report goes out
  // in parts. (A comma would end the title, so there is none in it.)
  const parts = [];
  for (const line of lines) {
    const text = line.slice(0, 3900);
    if (parts.length && parts.at(-1).length + text.length < 3900) parts.push(`${parts.pop()}\n${text}`);
    else parts.push(text);
  }
  const annotations = parts.map(
    (part, i) => `::notice title=Android emulator: ${passed} checks passed and ${failed.length} failed (part ${i + 1} of ${parts.length})::${escape(part)}`,
  );
  if (failed.length) {
    annotations.push(
      `::error title=Android emulator: ${failed.length} check(s) failed::${escape(
        // The tail of the crash log only when it is about the app: on one
        // image it was nothing but the screenshot tool crashing.
        `${failed.map((r) => `${r.name}${r.detail ? `: ${r.detail}` : ""}`).join("\n")}${crash.includes(PKG) ? `\n${crash.slice(-1500)}` : ""}`.slice(0, 6000),
      )}`,
    );
  }
  fs.writeFileSync(path.join(outDir, "annotations.txt"), `${annotations.join("\n")}\n`);
  console.log(`\n${passed} passed, ${failed.length} failed. Report and screenshots: ${outDir}`);
  process.exit(failed.length ? 1 : 0);
}
