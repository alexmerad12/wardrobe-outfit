# The email that confirms a new account

A person who signs up with an email types the code we send them. Google sign-ups skip it: Google has already
checked the address.

- `email-confirmation.mjs` shows whether Supabase asks for it, and turns it on (`--on`) or off (`--off`).
- `confirm-signup.html` is the email, in both languages because Supabase has one template for everyone.

**On or off, the site works.** With confirmation off, Supabase signs the person in at once and the code step never
shows. With it on, `/signup` shows the step after the form, and `/login` shows it to someone whose password is right
but whose email was never confirmed (`src/components/confirm-email-step.tsx`).

**A code, not a link.** A link in an email opens the phone's browser. The Android app and the site on an iPhone's
home screen keep their own session, so the person would finish in the browser and find the app still signed out.

**Keep it on while Google sign-in is offered.** Supabase links a Google sign-in to the account that already holds the
same email. When that email was never confirmed it drops the account's password first; with confirmation off every
email counts as confirmed, so somebody who registered a stranger's address would keep a password to that stranger's
account.

**Limits.** Supabase sends at most 30 emails an hour (`rate_limit_email_sent`), one a minute per person, through
Resend, whose free plan stops at 100 a day and 3,000 a month (resend.com/pricing, read 2026-12-22). An email past a
limit is refused, not queued, and no account is made: the person reads "Too many attempts" (Supabase's limit) or
"Something went wrong" (Resend's) and can try again later. A busy launch day needs both raised.

After any change to the email, have a real one sent and read it: Supabase does not check a template. No password is
needed for that: make an unconfirmed account on an address of your own with the admin API (`createUser`,
`email_confirm: false`), then call the public `auth.resend({ type: "signup", email })`, the page's own "send a new
code". Delete the account after. Last done 2026-12-30, the day confirmation was turned on: in the inbox within 2
seconds, with the code Supabase expects.
