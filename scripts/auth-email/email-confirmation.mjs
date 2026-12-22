// Supabase's "Confirm email" for Linette: is it on, and turn it on or off.
// README.md beside this file says what it changes for people and why.
//
//   node scripts/auth-email/email-confirmation.mjs         shows the state, changes nothing
//   node scripts/auth-email/email-confirmation.mjs --on    an email sign-up needs the code we email
//   node scripts/auth-email/email-confirmation.mjs --off   back to no confirmation
//
// Needs SUPABASE_ACCESS_TOKEN (a personal access token), from the environment
// or from the .env one folder above the project. It is never printed. On a PC
// whose antivirus reads HTTPS: NODE_OPTIONS=--use-system-ca.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PROJECT = "oiefqivxuchsskfujopd";
// Another address only to rehearse this script against a stand-in.
const API = process.env.SUPABASE_API_URL ?? "https://api.supabase.com";
const near = (path) => fileURLToPath(new URL(path, import.meta.url));

const EMAIL = {
  // The code in the subject: readable from the notification, without opening
  // the email.
  mailer_subjects_confirmation: "{{ .Token }}: your Linette code / ton code Linette",
  mailer_templates_confirmation_content: readFileSync(near("./confirm-signup.html"), "utf8").replace(/\r\n/g, "\n"),
};

function stop(message) {
  console.error(`\nStopped: ${message}`);
  process.exit(1);
}

function accessToken() {
  if (process.env.SUPABASE_ACCESS_TOKEN) return process.env.SUPABASE_ACCESS_TOKEN;
  try {
    const line = readFileSync(near("../../../.env"), "utf8").match(/^SUPABASE_ACCESS_TOKEN=(.+)$/m);
    if (line) return line[1].trim().replace(/^["']|["']$/g, "");
  } catch {}
  return stop("no SUPABASE_ACCESS_TOKEN in the environment or in the .env above the project.");
}

const token = accessToken();

async function config(method, body) {
  const res = await fetch(`${API}/v1/projects/${PROJECT}/config/auth`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  // Supabase's reason is worth reading; the settings themselves hold secrets.
  if (!res.ok) stop(`Supabase answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

const sameEmail = (now) =>
  Object.entries(EMAIL).every(([name, value]) => String(now[name] ?? "").replace(/\r\n/g, "\n") === value);

function show(now) {
  console.log(`Confirm email: ${now.mailer_autoconfirm ? "OFF (any address counts as confirmed)" : "ON"}`);
  console.log(`The email carries the code: ${sameEmail(now) ? "yes" : "no, another email is set"}`);
  console.log(`Sent by: ${now.smtp_sender_name} <${now.smtp_admin_email}>, ${now.rate_limit_email_sent} emails an hour at most`);
  console.log(`Code: ${now.mailer_otp_length} digits, valid ${now.mailer_otp_exp / 60} minutes`);
}

const wanted = process.argv.slice(2);
if (wanted.some((a) => !["--on", "--off"].includes(a)) || wanted.length > 1) stop("use --on, --off, or nothing.");

show(await config("GET"));
if (!wanted.length) process.exit(0);

const on = wanted[0] === "--on";
// The email goes with the switch: the page asks for a code, so an email with
// a link would leave people stuck.
await config("PATCH", on ? { ...EMAIL, mailer_autoconfirm: false } : { mailer_autoconfirm: true });

console.log("\nChanged. Read back:");
const after = await config("GET");
show(after);
if (after.mailer_autoconfirm === on || (on && !sameEmail(after))) stop("Supabase did not keep the change.");
