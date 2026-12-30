# Google Play billing: what is built, what must be set up, what is not proven

Decided by the owner on 2026-11-13: the Android app sells the subscription itself, through Google Play, with
RevenueCat in between. Google forbids any other payment inside an app, so in the app the website's Stripe checkout
never opens.

The code is on main since 2026-11-16 (it was built on the branch `play-billing`) and depends on three settings
(section 4, steps 3 and 4). Without the PUBLIC key the app's paywall says subscriptions are not available in this
version, with no way to pay at all (better than Stripe, which Google forbids in the app). Without the server's key the
webhook answers 500 and the sync route 503. Nothing changes on the website. Turn the settings on while the app is only
in internal testing, then the phone test of section 5 must pass before the first production release. **Not yet proven:
a real test purchase on a phone** (section 5).

**State on 2026-12-30:** the RevenueCat project exists and is complete (section 4, step 3), and the household's two
accounts buy for free (step 6). **The app's paywall is ON** since that day's 2:29 PM deploy (4ed89e5, the first build
with the public key): `play-paywall.spec.ts` 7 of 7 on linette.app. Missing: the server's key (step 4), the Google
Cloud service account (section 3, item 3) and the real-time notifications (step 7). **Don't buy anything in the app
before the server's key is there:** Google would take the purchase and the account would stay locked. Nobody can run
into it today: only the household has the app, and its accounts never see the paywall.

## 1. How it works

- **In the app, the paywall** (`src/app/paywall/page.tsx`) shows Google Play's own prices and terms and buys through
  RevenueCat's Capacitor plugin (`src/lib/play-purchases.ts`). Like every plugin it is reached through
  `window.Capacitor.Plugins.Purchases`, nothing of it is bundled in the site. The page renders the website's version
  and the app's version of every price; `.web-only` / `.shell-only` show the right one before the first frame.
- **The customer id at RevenueCat is always the Supabase user id.** That is how the server knows which account a
  purchase belongs to. The plugin is configured (or switched with `logIn`) for the signed-in account before any plan
  is read or bought.
- **After a purchase or "Restore purchase"** the app calls `POST /api/play/sync`: the server re-reads that account at
  RevenueCat with the secret key and writes the `user_subscriptions` row. It asks up to 5 times, 2 s apart, because
  RevenueCat can lag Google Play by a few seconds.
- **`POST /api/revenuecat/webhook`** does the same for every account an event names (renewal, cancellation,
  expiry, failed payment, a purchase moved to another account). The event is only a signal: the row is always
  rewritten from RevenueCat's current answer, so late, repeated or out-of-order events are harmless, and no event id
  is stored. RevenueCat identifies itself with the Authorization value set in its dashboard.
- **One row per account, whoever sold it.** `user_subscriptions.source` is `stripe` or `play`
  (`supabase-migration-subscription-source.sql`, applied 2026-11-13). Each seller leaves the other's row alone
  unless its own subscription grants access (`mayOverwrite` in `src/lib/play-billing.ts`): a late Stripe "deleted"
  event cannot end a Google Play subscriber's access, and the other way round.
- **Access follows RevenueCat's entitlement** (`playStateFromSubscriber`): trial -> `trialing`, paid -> `active`,
  ended -> `canceled`, ended on a failed payment -> `past_due`. Google's grace period counts as active (set it to 0
  days in the Console to match Stripe, where a failed payment stops access at once).
- **Settings**: a Google Play subscription shows "Manage in Google Play" (Google's own subscription page). A Stripe
  subscription shows Stripe's portal in a browser and, in the app, one line saying it is managed on the web (no
  link: the app must not lead to another payment page).
- **Account deletion** stops a Google Play subscription from renewing first, through RevenueCat. If that fails,
  nothing is deleted and the screen says to cancel in Google Play. The RevenueCat customer is deleted afterwards.
- **The server refuses Stripe's checkout for the app** (`/api/checkout` answers 403 to the app's user agent), so no
  version of the app can open it.
- **Android**: `@revenuecat/purchases-capacitor` 14.1.0 (Play Billing Library 9), and the activity's `launchMode` is
  `singleTop` (with Capacitor's default `singleTask`, leaving the app to approve a payment in a banking app cancels
  the purchase: RevenueCat's installation guide).

## 2. The names (permanent once created in the Console: never renamed, never reused)

| What | Value |
|---|---|
| Subscription (Play Console) | `linette_premium` |
| Base plans | `weekly` (1 week, auto-renewing), `annual` (1 year, auto-renewing) |
| Offer on `annual` | `trial-7d`: 7 days free, eligibility "new customer acquisition: never had this subscription". The weekly plan has no offer: it pays from day one (the owner's call, 2026-11-26, the same rule as the website's checkout, `src/lib/checkout-trial.ts`) |
| RevenueCat entitlement | `premium` (`REVENUECAT_ENTITLEMENT` overrides it) |
| RevenueCat offering | the default one, with the packages "Weekly" (`$rc_weekly`) and "Annual" (`$rc_annual`) |

The code reads the plan from the base plan's name (`planFromPlayProduct`: "week" or "annual"/"year").

Prices: Stripe charges CA$6.99 a week and CA$79.99 a year. In the Console the price is set per country; set Canada
to the same numbers and let Google convert the others, then check each country's rounded price before saving. Google
keeps 15% of subscriptions.

## 3. What only the owner can open (in this order)

1. **Play Console** organization account (owner account hello@linette.app). Then, in it, a **payments profile**
   (the merchant account that receives the money: bank details and tax information, his to type). Both exist; the
   payout bank account is still missing (needed to be paid, not to sell).
2. **RevenueCat** account under hello@linette.app: he types the password. Free until US$2,500 of tracked revenue a
   month, then 1%; no card is asked for and webhooks are included (read 2026-12-22). Everything inside it is made by
   `scripts/revenuecat/setup.mjs` (section 4).
3. **A Google Cloud service account** that lets RevenueCat read purchases. From RevenueCat's "Google Play service
   credentials" guide, re-read 2026-12-22:
   - In a Google Cloud project of hello@linette.app (the owner's choice, 2026-12-30: the company's account, not his
     personal Gmail), turn on three APIs: Google Play Android Developer (`androidpublisher`), Google Play Developer
     Reporting (`playdeveloperreporting`) and Cloud Pub/Sub (`pubsub`).
   - Make a service account with the roles Pub/Sub Editor (Pub/Sub Admin if the topic of section 4, step 7 cannot be
     made) and Monitoring Viewer, and a JSON key for it.
   - Play Console > Users and permissions: invite the key's `client_email` for the app Linette only, with "View app
     information", "View financial data, orders, and cancellation survey responses" and "Manage orders and
     subscriptions". The last two must be given under ACCOUNT permissions: under app permissions alone RevenueCat
     cannot validate purchases (its troubleshooting page, read 2026-12-30). (The guide's fourth, "Manage store
     presence", lets RevenueCat create products in Google Play: ours exist already.)
   - RevenueCat > the Google Play app > Service Account Credentials JSON: upload the key, then delete the local file.
   - Google can take up to 36 hours to accept it. Editing a subscription's description in the Console, saving, then
     putting it back can make it immediate (the guide: "not guaranteed to work").
   - A Google Cloud organization made on or after 2024-05-03 refuses new service account keys
     (`iam.managed.disableServiceAccountKeyCreation`, or the older `iam.disableServiceAccountKeyCreation`) and outside
     members (`iam.allowedPolicyMemberDomains`) by default; making the service account itself is not blocked (Google's
     "secure by default" page, read 2026-12-30). hello@linette.app is a Workspace account, so its projects sit in one.
     The owner's yes of 2026-12-30: lift those two for this project ONLY, never for the organization. The outside
     member that has to be let in is Google Play's own sender,
     `google-play-developer-notifications@system.gserviceaccount.com` (section 4, step 7).
   - RevenueCat's tool can do this part by itself (`setup google`, marked experimental), but it asks for access to
     everything in the Google Cloud account through a sign-in Google flags as unverified: not used.

## 4. Setup, once those exist (Claude does these with him)

1. Upload a first build to internal testing (a subscription cannot be created before the app has a build with the
   billing library). Needs the upload key (`docs/play-store-listing.md`, section 6).
2. Create the subscription, the two base plans and the trial offer of section 2. Activate them. DONE 2026-11-27, all
   active, 175 countries/regions: `weekly` CA$6.99 (grace 3 days), `annual` CA$79.99 and US$59.99 (grace 14 days),
   `trial-7d` on `annual`; the other countries' prices are Google's conversions (US weekly US$4.89). Step 1 was
   already done: version 18 carries RevenueCat's plugin and its billing library. In the Console in French, price
   fields want a decimal comma ("6,99").
3. `node scripts/revenuecat/setup.mjs` makes the RevenueCat side: the project, the Google Play app, the two products,
   the entitlement `premium` attached to both, the default offering with its two packages, and the webhook
   (`https://linette.app/api/revenuecat/webhook`) with an Authorization value made for it. It puts the PUBLIC Google
   key ("goog_...") and the webhook's value on Vercel, production and preview (`NEXT_PUBLIC_REVENUECAT_ANDROID_KEY`,
   `REVENUECAT_WEBHOOK_AUTH`). It looks first and creates only what is missing; `--look` changes nothing. It works
   through RevenueCat's own command-line tool, which the owner signs in once in his browser: that login can do
   everything on the account, so sign it out at the end (both commands are at the top of the script). Customers >
   transfer behaviour: keep the default (a restore moves the purchase to the account that restores it).
   DONE 2026-12-30, checked with `--look` afterwards: all 15 pieces exist. RevenueCat's own "Test Store" app came
   with the project and is left alone.
4. The server's key, `REVENUECAT_SECRET_KEY`: in RevenueCat, Project settings > API keys > new secret key, version
   **V1**, made and copied by the owner. Our server speaks API v1 and a V2 key is refused there (403, code 7723);
   RevenueCat's API and tool only make V2 keys. Then `node scripts/revenuecat/setup.mjs --server-key` takes it from
   the clipboard, tries it on RevenueCat, puts it on Vercel and clears the clipboard. If a new project offers no V1
   key, `src/lib/play-billing-server.ts` has to move to API v2.
5. Redeploy: the public key is read when the site is built. Then two checks: the webhook's test event from
   RevenueCat's dashboard answers 200 (the key is set and the Authorization value is right; 500 means the key is
   missing: the route looks for it first, seen 2026-12-30; it does not prove that the key works), and
   `POST /api/play/sync` as a signed-in account answers without an error (the key works).
6. Play Console > Manage account > Play app settings > License testing (`/license-tester`): tick the tester list,
   save, so test purchases cost nothing. DONE 2026-12-30: the list "Household" (the owner and his wife), response
   RESPOND_NORMALLY. An internal tester who is NOT on it pays real money.
7. Real-time notifications, so a cancellation reaches us in minutes: RevenueCat > the Google Play app > Google
   developer notifications > Connect to Google, copy the topic; Play Console > Monetize with Play > Monetization
   setup: paste it, "Subscriptions, voided purchases, and all one-time products", save, "Send test notification".
   RevenueCat then shows when it last received one. Leave "Track new purchases from server-to-server notifications"
   off.

## 5. The test that must pass before this goes to main

On a real phone, with the internal-testing build installed from Google Play and a license-tester Google account. The
build has to be version 21 or later: since 2026-12-30 the release app is shrunk by R8, RevenueCat's code included
(`docs/android-shell-plan.md`, "Google Play's 2027 rules"), and only a purchase proves that nothing needed was cut. From
RevenueCat's sandbox guide: the phone has a screen lock (a PIN), the tester has opened the internal test's opt-in
link, and only ONE of the phone's Google accounts is a license tester (several accounts can make a test purchase
fail: if it does, sign the others out for the test). A test weekly plan renews every 5 minutes and a yearly one every
30 minutes, 6 times at most.

1. A new Linette account reaches the paywall: Google Play's prices show, the annual plan offers the free week, the
   weekly plan offers none.
2. Buy the annual plan: Google's sheet opens with the free week, the app enters, the row reads `source = play`,
   `status = trialing`. (A weekly purchase starts paid: `status = active`.)
3. RevenueCat's dashboard shows the webhook delivered with a 200.
4. Cancel in Google Play: within minutes the row reads `cancel_at_period_end = true`, Settings says "Ends on".
5. Let it expire (test subscriptions do in minutes): the paywall comes back.
6. Sign in with a second Linette account on the same phone, tap Restore: the purchase moves, the first account loses
   access.
7. Delete an account that holds an active subscription: Google Play shows it cancelled, the account is gone.

## 6. Proven so far, and not

Proven (2026-11-13, a local production build):
- The pure rules: 19 unit tests in `src/lib/play-billing.test.ts` (plans, trial, grace period, refund, transfer,
  which seller may write a row).
- The paywall in the app, played in a browser with a stand-in for the plugin: `tests/e2e/play-paywall.spec.ts`, 7
  tests (store prices and terms only, no promise of a trial Google does not offer, buy, closing the sheet, a store
  failure, restore, the server's refusal of Stripe's checkout). It needs an account the paywall stops and a build
  with the public key: the top of that file says how. The standing e2e account was created on 2026-06-11, before the
  paywall cutoff, so it is let through for ever: the run of that day used a throwaway account made and deleted by a
  script.
- The webhook: 401 without or with a wrong Authorization, 200 and nothing done for the dashboard's test event, 400
  without an event, 500 (so RevenueCat retries) when RevenueCat cannot be read, 500 when not configured.
- The smoke suite still passes (21 tests), and the Android build carries the plugin (the run's "Android build"
  notice and the emulator check, which now requires `Purchases` among the plugins).
- The Android app with the plugin, on the Android 15 emulator (run 43538533999 of the branch): all 27 checks pass,
  `Purchases` is among the plugins the page sees, Back and "comes back where it was" still hold with `singleTop`.
  The build: debug app 7,932 KB (it was 3,976 KB), release bundle 5,968 KB, still no native library. The release app
  now asks for `com.android.vending.BILLING` and `ACCESS_NETWORK_STATE` on top of internet and location, and still
  no advertising id. The first run of the branch failed one check (the page had not shrunk 1.2 s after the keyboard
  opened): timing on the runner, the check now waits for it (`known-root-causes.md`).

Proven (2026-12-22, no RevenueCat account yet):
- `scripts/revenuecat/setup.mjs`, played against stand-ins for RevenueCat's tool, its API and Vercel's: an empty
  account, one left half-finished, and one already complete (nothing made twice). With an empty clipboard,
  `--server-key` stops and says so.
- Every API v1 call the server makes is still in RevenueCat's reference. A wrong key answers 401 (code 7225).

Proven (2026-12-30, the real account): `setup.mjs` made the whole project in one run, and `--look` found all of it.
The same day, in the shrunk release app on the Android 15 emulator (version 21, run 52835374266): RevenueCat's library starts with a
made-up key, and both the customer and the prices come back as "error 11, credentials issue" from its server, so its
code survives R8 up to there. The billing sheet itself does not open without a Play Store account.

NOT proven, and why:
- `setup.mjs --server-key` with a real key.
- `product_plan_identifier`, which the code reads to tell weekly from annual: the reference's sample answer does not
  show it. Check it on the first real one.
- Anything against a real RevenueCat project: the shape of its real answers (the code follows the API v1 reference),
  the webhook's delivery, the cancel call used by account deletion (the reference shows an order id like
  `GPA.3309-9122-6177-45730`; the code strips the `..N` renewal suffix, which is an assumption).
- A real purchase: needs a phone with Google Play and a license tester. GitHub's emulators have no Play Store
  account.
- What the plugin's raw error looks like when the person closes Google's sheet (the code accepts `code: "1"` at the
  top level or under `data`, and `userCancelled: true`).
