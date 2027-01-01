# Linette Pre-Launch Checklist

Running list of what's done and what remains before full public launch (vs. friends/beta testing, which is ready now).

**Operator:** 9537-1076 Quebec Inc.
**Domain:** linette.app
**Primary contact (user-facing):** hello@linette.app
**Developer contact (Google policy notices):** alex@automatable.co

---

## ✅ Done

### Infrastructure
- [x] Supabase project `oiefqivxuchsskfujopd` (us-west-2, Free tier; region checked 2026-10-17 through the Management API). Vercel functions run next to it in `pdx1`, and `/api/cron/keepalive` (every 3 hours, four requests a run, since 2026-12-07: once a day drew a pause warning) stops the free plan's idle pause
- [x] Multi-tenant schema with Row Level Security on every table
- [x] Per-user storage bucket (`clothing-images`) with folder-level RLS
- [x] Wife's wardrobe migrated from Vercel KV → Supabase (45 items)
- [x] Vercel production deploy wired to `linette.app`
- [x] Supabase env vars (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`) set in Vercel production

### Auth
- [x] Email + password sign-up and sign-in
- [x] Google OAuth (Supabase provider wired, Google Cloud Console OAuth Client created)
- [x] `/auth/callback` route handles PKCE code exchange
- [x] Sign-out button on Profile page
- [x] Session cookie refresh via `src/proxy.ts` (Next 16 proxy convention)
- [x] Protected routes 401 on `/api/*` and redirect to `/login` on pages

### Privacy & security
- [x] `/privacy` and `/terms` pages (9537-1076 Quebec Inc.)
- [x] Cross-tenant RLS smoke test passes — `scripts/security-test.ts`
- [x] No service-role key in client bundle
- [x] Image upload signed URLs expire quickly

### PWA install
- [x] `manifest.json` with "Linette" name, icons, standalone display
- [x] iOS `apple-touch-icon`, status bar, web app title
- [x] Install prompt component on Profile page (native Android install, iOS instructions)

---

## 🚧 Before public launch

### Auth / security
- [ ] **Photo bucket → private + signed URLs** (audit A7; decided 2026-06: keep public during beta, switch before App Store submission — target August given a September launch). Since 2026-12-30 nobody can list the files any more (until then anyone could, with the site's public key, so "unguessable" addresses protected nothing: `known-root-causes.md`). What is left: `clothing-images` is a public bucket, so whoever has a photo's exact address can open it, and a shipping consumer app should not serve user photos to anyone holding a URL. ~Half-day: flip the bucket private, mint signed URLs everywhere images render (wardrobe grid, cards, share images) and on server-side AI fetches (analyze/normalize/try-on). Update `/privacy` + FAQ copy afterwards to claim read protection again.
- [x] ~~Open Google sign-up~~: the invite gate (2026-06, `INVITE_ONLY`) is gone from the code, and `/signup` offers Google like `/login` (`CLAUDE.md`, Auth + admin).
- [x] ~~Email confirmation ON~~: a code typed in the app, on since 2026-12-30 (`scripts/auth-email/`). A real code email and a real Google sign-up were checked on linette.app that day.
- [ ] **Google sign-in branding** (rewritten 2026-11-09 from Google's current pages). With only name, email and profile there is no warning screen and no user limit: until the brand is verified the consent screen just shows the Supabase project host, not "Linette". It is self-serve now: Google Auth Platform → Branding → "Verify Branding" (minutes when automatic, 2-3 business days when a person reviews), then "Publish branding". Site side DONE 2026-11-09: a public home that is more than a login (`https://linette.app/launch`), the privacy policy says what Google sign-in shares, robots and sitemap are public. Left for the owner, signed in to Google Cloud as the account that owns project 797306386794: app name exactly "Linette"; home page `https://linette.app/launch` (the root redirects, and the home page may not redirect); privacy `https://linette.app/privacy`; terms `https://linette.app/terms`; authorized domain `linette.app`, verified as a DOMAIN property in Search Console by that same account; a square 120 px logo under 1 MB; a support email that is that account or a Group it manages; Audience → "Publish app"; then "Verify Branding" once (cancelling twice in a week starts a cooldown). If it stalls on the `supabase.co` redirect domain: "Request additional review", or move web sign-in to Google Identity Services + `signInWithIdToken` (the Android app needs that anyway), or a Supabase custom domain (paid plan + US$10 a month).
- [x] ~~Add test users in Google Cloud for friends who use Google sign-in~~: not needed. An app that asks only for name, email and profile works for any Google account, on the tester list or not, with no warning screen (Google's "Manage App Audience" page, support.google.com/cloud/answer/15549945, read 2026-12-22). Supabase asks Google for `email profile` and nothing else (read from the redirect the same day).
- [x] ~~Rate limiting on AI endpoints~~ — done (June audit, C4): per-user daily caps on all five Gemini endpoints (suggest 3 / refine 10 / packing 2 / analyze 40 a day; try-on 15 a MONTH since 2026-11-09, it was 3 a day) and on background removal (normalize 60), user-local-day reset, refunds on failures, admin bypass, KV-outage alerting.
- [x] ~~Account deletion button~~ — done: Profile → Settings → Privacy has the full delete-account flow backed by `/api/account/delete` (+ data export beside it).
- [x] ~~Password reset flow~~ — done: `/forgot-password` → Supabase reset email → `/auth/callback` → `/welcome` set-password.

### Content / legal
- [ ] Real app logo (1024×1024 PNG) for consent screens + store listings + favicon + PWA icons.
- [ ] Have a lawyer review `/privacy` and `/terms` before large-scale public launch.
- [ ] Add cookie/consent banner if targeting EU users seriously.
- [ ] Set up email forwarding: `hello@linette.app` → `alex@automatable.co` so support requests don't get lost.

### Mobile (Phase B Part 2 — separate plan)
- What is built, what is planned and the research behind it: `docs/android-shell-plan.md`. The Android shell was built on 2026-11-13 (not on the store yet); the listing texts, declarations and data safety answers are in `docs/play-store-listing.md`. Native Google sign-in, Play billing and App Links wait on three accounts only the owner can open.
- [x] **Store order (2026-10-23): Google Play first, then the App Store** (the owner's plan; checked the same day, it is the better order). The owner tests on a Pixel 10, and an Android build needs no Mac (iOS needs Xcode). Google's 12-testers / 14-days closed test applies only to personal developer accounts created after Nov 13 2023 (support.google.com/googleplay/android-developer/answer/14151465); this account is an organization (DUNS 243370174), so internal testing can go straight to production. Google's first review is quicker and more lenient; Apple adds Sign in with Apple (4.8, Google sign-in is offered) and rejects apps that feel like a website in a wrapper (4.2). $25 once vs $99 a year.
- [x] ~~**Google Play Console** enrollment ($25 one-time)~~: organization account "Linette App", 2026-11-16.
- [ ] **Apple Developer Program** enrollment ($99/yr, 2–5 day approval). Required if shipping to App Store.
- [x] Capacitor wrap, Android: done 2026-11-13 (`android/`, built and tried on emulators by `.github/workflows/android.yml`).
- [ ] Capacitor wrap, iOS (needs a Mac with Xcode).
- [ ] **Before the Android app can be published: its subscription must work.** Decided 2026-11-13: Google Play billing through RevenueCat. Built and set up; what is missing, and the purchase test that must pass first, are in `docs/play-billing.md`.
- [x] ~~Upload key and Play App Signing~~: done, version 21, the one to publish, is on internal testing since 2027-01-01 (`HANDOFF.md`).
- [x] ~~Bundle ID decided + locked~~: `app.linette`, permanent on Google Play since the first upload (2026-11-16). Apple's record takes the same one.
- [ ] Apple Sign In (required by Apple guideline 4.8 since Google OAuth is offered on iOS).
- [x] ~~Google sign-in inside the Android app~~: done without the native plugin, in a Chrome tab (`@capacitor/browser`), and it works on the owner's phone since 2026-11-22 (`HANDOFF.md`). iOS: decide with its own wrap.
- [x] ~~Deep link for that sign-in, Android~~: `app.linette://auth/callback`, handed only to this app (`docs/android-shell-plan.md`). iOS: Universal Links, with its own wrap.
- [ ] App icons and splash screens, iOS (Android's are done: `scripts/android-icons.mjs`).
- [x] ~~Hide the Profile "Install Linette" card inside the store app~~: done 2026-11-13 (`isShellUserAgent` in `install-prompt.tsx`).
- [x] ~~Dark mode in the store app~~: the shell's theme is a DayNight one, and on the Android 15 emulator a switch of the phone to dark and back reached the open page (2026-11-13). Still worth one look on the Pixel in both modes, during the purchase test.
- [x] ~~Google Play's Data safety form~~: sent 2026-11-26 and approved the same day (`docs/play-store-listing.md`, section 5).
- [ ] Apple's privacy labels (the answers are in the same section).
- [ ] TestFlight / Play Internal Testing builds to 2–3 friends before public submission.
- [ ] **Decide the Apple developer name BEFORE creating the first App Store record.** It can read "Linette" only if Linette is a registered trade name of 9537-1076 (Quebec "déclaration de mise à jour courante", free), and it is set once, when the first app record is created, never changed after; otherwise it shows "9537-1076 Québec inc." forever. Seller always shows the legal name. Google Play publicly shows the legal name, address, developer email and phone.
- [x] Entity decided (2026-10-14): stays 9537-1076 Québec inc. + DUNS 243370174, no restructure. When filling store and SMS forms, copy the legal name and address EXACTLY as Apple's D-U-N-S lookup shows them (accents, unit number): registrations reject spelling mismatches.
- [x] ~~A public account-deletion URL (Play)~~ — done 2026-11-09: `https://linette.app/delete-account` (EN/FR). ~~18+ in the terms and at sign-up~~ — done the same day (Gemini's API terms require 18+).
- [x] ~~Gemini consent screen (Apple 5.1.2(i)) and the 18+ confirmation~~ — done 2026-11-09: `/consent`, once per account, before the paywall and before any AI call. ~~Approximate location only~~ — done the same day: positions are rounded to about 11 km before they leave the phone, so Play's Data safety form can say "approximate location".
- [x] ~~Report button on AI output (Play AI policy)~~ — done 2026-11-09: "Report this result" under the outfit, the try-on and the packing results, saved in `ai_reports`, listed in `/admin`, "offensive" also emailed to hello@linette.app.
- [x] ~~Outside the web app, for Google Play: the reviewer's account, the screenshots, the Console's forms~~: done, approved with Google's first review on 2026-11-26 (`docs/play-store-listing.md`).
- [ ] The same for Apple, plus a Mac with Xcode 26 for iOS builds.

### Subscriptions
- [x] Web billing LIVE on Stripe (checkout, webhook, billing portal; CLAUDE.md "Billing (Stripe)"): CA$6.99/week, or CA$79.99/year with a 7-day trial on a first subscription (the trial moved from the weekly plan to the yearly one on 2026-11-26; the yearly price was CA$59.99 until 2026-11-13). Accounts created before 2026-06-12 are grandfathered free. No real subscribers yet.
- [ ] Android app: the paywall and Restore Purchases are live in the app, and the RevenueCat project exists (2026-12-30), the server's key and Google's service account too (2027-01-01). Left: the owner drops Google's key file into RevenueCat, then the purchase test on a real phone (`docs/play-billing.md`).
- [ ] iOS app: the same through StoreKit (RevenueCat covers both), with its own wrap.
- [x] ~~`<SubscriptionGuard>` wrapper~~: done as the middleware page gate (`src/lib/supabase/proxy.ts`), which sends non-subscribers to `/paywall`, plus the API 402 gate (`src/lib/require-subscription.ts`).
- [x] ~~Pricing / plan selection page~~: `/paywall` (annual pre-selected).

### Data hygiene
- [ ] Once wife's migration is clearly stable (≥1 week), delete the legacy Vercel KV blob at key `wardrobe-data`.
- [ ] Delete legacy Vercel Blob images once all items have been re-uploaded to Supabase Storage. The `wardrobe-images` Blob store holds 47 photos from April 2026 (317 MB, public URLs), and 2 real `clothing_items` rows still point at them (10 on 2026-10-16, 2 on 2026-11-17): migrate those 2 into Supabase Storage first, then delete. Keep `models/` (the background-removal model).
- [x] Unreferenced photos in `clothing-images`: the 817 files no piece pointed at (644.1 MB) were deleted on 2026-11-19, the bucket is 188.5 MB of 1 GB (`known-root-causes.md`). The app stops leaving new ones since 2026-11-21 (`CLAUDE.md`, "Photo files go when nothing needs them"); a tab killed mid-upload can still leave one, so re-run the storage audit now and then.

### Polish
- [x] ~~First-run UX for empty accounts~~ — done: 4-step onboarding wizard + dedicated empty-wardrobe home state with add-item CTAs.
- [x] ~~Error feedback for failed uploads / saves~~ — done (June audit, C2/C3): every mutation checks the response; loads distinguish error-from-empty with retry; upload tiles show localized errors.
- [x] ~~Loading skeletons~~ — done on home / wardrobe / suggest / favorites, and on Profile since 2026-11-16 (a placeholder instead of 0 while the numbers load).
- [x] ~~og:image / twitter:card~~ — done: `opengraph-image.png` + `twitter-image.png` + metadata in `layout.tsx`.
- [x] ~~SEO remainder: `sitemap.xml` + `robots.txt`~~: live since 2026-11-09 (`src/app/sitemap.ts`, `src/app/robots.ts`).

---

## 📅 Friend beta (ready now)

Share `https://linette.app` with friends. They sign up with Google, or with an email, a password and the code we email them. They can install the PWA (on an iPhone: the icon first, then sign up inside it with an email, `HANDOFF.md`):

- **iPhone (Safari):** Share → Add to Home Screen
- **Android (Chrome):** the in-app install prompt on the Profile page, OR browser menu → Install app
