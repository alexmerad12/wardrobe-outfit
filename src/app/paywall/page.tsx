// /paywall — the first surface a newly-onboarded user hits.
//
// Brand framing matches /login and /signup: damask backdrop, ivory
// card, Bodoni headings, black ink CTA. Two plan cards stacked
// vertically (mobile-first). Annual is pre-selected with the
// "Save 78%" badge (CA$79.99 a year against 52 weeks at CA$6.99, since
// 2026-11-13; it was CA$59.99 and 84%) so the default click pushes users to the
// commit-anchor — per the deep-research recommendation that
// weekly+trial maximises Year-1 LTV but annual buys retention.
// Since 2026-11-26 the 7-day free trial is on the annual plan as well
// (the owner's call: the free path leads to the plan that commits,
// src/lib/checkout-trial.ts), and the weekly plan pays from day one.
// In the app each card shows the trial Google actually offers, if any.
//
// Apple-compliance bar (Cal AI precedent, April 2026): the auto-
// renewal price must be at least as prominent as the trial price,
// and disclosure copy must include duration + what becomes
// inaccessible + downstream charge. We surface "$79.99 per year" and
// the "Free for 7 days, then $79.99/year, auto-renews" line together,
// no toggle hiding the renewal terms.
"use client";

import * as React from "react";
import Link from "next/link";
import { PatternRoseDamask, type Palette } from "@/components/brand/patterns";
import { useLocale } from "@/lib/i18n/use-locale";
import { createClient } from "@/lib/supabase/client";
import { invalidatePreferences } from "@/lib/preferences-client";
import { isShellUserAgent } from "@/lib/native-shell";
import {
  buyPlayPlan,
  forgetPurchase,
  loadPlayPlans,
  purchaseLeftOpen,
  restorePlayPurchases,
  syncPlayAccess,
  type PlayPlans,
} from "@/lib/play-purchases";

// Inside the Android app the subscription is sold by Google Play, never by
// Stripe (Google forbids another payment in an app). The page renders both
// versions of every price and note: `.web-only` and `.shell-only`
// (globals.css) show the right one before the first frame, so the app
// never flashes the website's prices. Google Play's own prices replace the
// placeholders once the store has answered.
type PlayStore =
  // No answer yet (in a browser it stays here: the parts that read it are
  // hidden there).
  | { state: "waiting" }
  | { state: "ready"; userId: string; plans: PlayPlans }
  | { state: "unavailable" };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The server reads the purchase from RevenueCat, which can lag Google Play
// by a few seconds: ask a few times before saying it is pending.
async function enterOncePaid(tries = 5): Promise<boolean> {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (attempt > 0) await sleep(2000);
    if (await syncPlayAccess().catch(() => false)) {
      // Full navigation so the proxy re-checks access on the way.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = "/";
      return true;
    }
  }
  return false;
}

const BRAND_PALETTE: Palette = [
  "#ffffff",
  "#f4f4f4",
  "#000000", "#000000", "#000000", "#000000",
  "#1a1a1a",
  "#000000",
];

type Plan = "weekly" | "annual";

export default function PaywallPage() {
  const { t } = useLocale();
  const [selected, setSelected] = React.useState<Plan>("annual");
  const [submitting, setSubmitting] = React.useState(false);
  // The key of a message, translated where it is shown.
  const [error, setError] = React.useState<string | null>(null);
  const [signingOut, setSigningOut] = React.useState(false);
  const [play, setPlay] = React.useState<PlayStore>({ state: "waiting" });
  const [restoring, setRestoring] = React.useState(false);
  // A payment was made, or may have been: the button says we are checking.
  const [checking, setChecking] = React.useState(false);

  // In the app: ask Google Play for the plans and their prices.
  React.useEffect(() => {
    if (!isShellUserAgent(navigator.userAgent)) return;
    let cancelled = false;
    (async () => {
      let userId: string | undefined;
      try {
        const { data } = await createClient().auth.getUser();
        userId = data.user?.id;
        if (!userId) throw new Error("no signed-in account");
        const plans = await loadPlayPlans(userId);
        if (cancelled) return;
        setPlay({ state: "ready", userId, plans });
        // The annual plan is the default; fall back when Google has only one.
        if (!plans.annual && plans.weekly) setSelected("weekly");
      } catch (err) {
        console.error("[paywall] Google Play plans not loaded:", err);
        if (!cancelled) setPlay({ state: "unavailable" });
        return;
      }
      // A purchase Android interrupted (src/lib/play-purchases.ts): ask the
      // server about it before asking this person for money again.
      if (!purchaseLeftOpen(userId)) return;
      setChecking(true);
      if (await enterOncePaid()) return;
      // Gone from this page meanwhile: the next visit asks again.
      if (cancelled) return;
      forgetPurchase();
      setError("paywall.playError");
      setChecking(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function onBuyInApp() {
    if (play.state !== "ready") return;
    const plan = selected === "annual" ? play.plans.annual : play.plans.weekly;
    if (!plan) return;
    setSubmitting(true);
    setError(null);
    try {
      const outcome = await buyPlayPlan(play.userId, plan);
      if (outcome === "bought") {
        setChecking(true);
        if (await enterOncePaid()) return;
        setError("paywall.playPending");
      } else if (outcome === "owned") {
        // This Google account already pays for Linette: for this account, or
        // for another one, and then only the person may move it (Restore).
        setChecking(true);
        if (await enterOncePaid(1)) return;
        setError("paywall.playOwned");
      } else if (outcome === "pending") {
        setError("paywall.playPending");
      }
    } catch (err) {
      console.error(err);
      setError("paywall.playError");
    }
    setChecking(false);
    setSubmitting(false);
  }

  async function onRestore() {
    if (play.state !== "ready") return;
    setRestoring(true);
    setError(null);
    try {
      await restorePlayPurchases(play.userId);
      if (!(await syncPlayAccess())) setError("paywall.restoreNone");
      else {
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.href = "/";
        return;
      }
    } catch (err) {
      console.error(err);
      setError("paywall.playError");
    }
    setRestoring(false);
  }

  const playPlans = play.state === "ready" ? play.plans : null;
  // What a price reads while Google Play has not answered yet.
  const pending = play.state === "unavailable" ? "–" : "…";

  // Escape hatch — the paywall is a dead end by design (hard gate),
  // but "I signed up with the wrong email / I already have an
  // account" needs a way out. Sign out and land on /login.
  async function onSignOut() {
    setSigningOut(true);
    try {
      await createClient().auth.signOut();
      invalidatePreferences();
    } finally {
      // Full reload on purpose: drops every bit of signed-in client state.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = "/login";
    }
  }

  async function onContinue() {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ plan: selected }),
      });
      // Already subscribed (e.g. came Back to the paywall after paying):
      // the server refuses a second subscription, so just go home.
      if (res.status === 409) {
        // Full navigation so the middleware re-checks access on the way.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.href = "/";
        return;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error ?? "Checkout failed");
      }
      const { url } = (await res.json()) as { url: string };
      window.location.href = url;
    } catch (err) {
      console.error(err);
      setError("paywall.checkoutError");
      setSubmitting(false);
    }
  }

  return (
    <>
      <style>{PAYWALL_CSS}</style>
      <div className="paywall-shell">
        <div className="paywall-wall" aria-hidden="true">
          <PatternRoseDamask
            palette={BRAND_PALETTE}
            viewBoxWidth={2400}
            viewBoxHeight={2400}
          />
        </div>
        <div className="paywall-vignette" aria-hidden="true" />

        <div className="paywall-content">
          <main className="paywall-card">
            <h1 className="pw-title">{t("paywall.welcome")}</h1>
            <p className="pw-sub">{t("paywall.chooseHow")}</p>

            <div className="pw-plans">
              {/* Annual: pre-selected, savings anchor, and the plan with the
                  7-day free trial (since 2026-11-26) */}
              <button
                type="button"
                className={`pw-plan ${selected === "annual" ? "is-selected" : ""}`}
                onClick={() => setSelected("annual")}
                aria-pressed={selected === "annual"}
                data-plan="annual"
              >
                <div className="pw-plan-head">
                  <span className="pw-plan-label">{t("paywall.annualLabel")}</span>
                  <span className="pw-pills">
                    <span className="pw-badge web-only">{t("paywall.annualBadge")}</span>
                    {playPlans?.savePercent != null && (
                      <span className="pw-badge shell-only">
                        {t("paywall.playSaveBadge", { percent: playPlans.savePercent })}
                      </span>
                    )}
                    <span className="pw-trial-pill web-only">{t("paywall.annualTrial")}</span>
                    {/* Google decides who still gets the free week: the pill
                        shows only when the offer comes back for this person. */}
                    {playPlans?.annual?.trialDays != null && (
                      <span className="pw-trial-pill shell-only">
                        {t("paywall.playTrial", { days: playPlans.annual.trialDays })}
                      </span>
                    )}
                  </span>
                </div>
                <div className="pw-price">
                  <span className="pw-price-main web-only">{t("paywall.annualPrice")}</span>
                  <span className="pw-price-main shell-only" data-play-price="annual">
                    {playPlans?.annual?.price ?? pending}
                  </span>
                  <span className="pw-price-per">{t("paywall.annualPer")}</span>
                </div>
                <div className="pw-equiv web-only">{t("paywall.annualEquiv")}</div>
                {playPlans?.annual?.perWeek && (
                  <div className="pw-equiv shell-only">
                    {t("paywall.playAnnualEquiv", { price: playPlans.annual.perWeek })}
                  </div>
                )}
                <div className="pw-note web-only">{t("paywall.annualNote")}</div>
                <div className="pw-note shell-only">
                  {playPlans?.annual?.trialDays != null
                    ? t("paywall.playAnnualNoteTrial", {
                        days: playPlans.annual.trialDays,
                        price: playPlans.annual.price,
                      })
                    : t("paywall.playAnnualNote")}
                </div>
              </button>

              {/* Weekly: pays from its first day on the website (no trial
                  since 2026-11-26); in the app, whatever Google offers */}
              <button
                type="button"
                className={`pw-plan ${selected === "weekly" ? "is-selected" : ""}`}
                onClick={() => setSelected("weekly")}
                aria-pressed={selected === "weekly"}
                data-plan="weekly"
              >
                <div className="pw-plan-head">
                  <span className="pw-plan-label">{t("paywall.weeklyLabel")}</span>
                  {/* No weekly trial is offered in the Console; should Google
                      ever return one, the screen says so truthfully. */}
                  {playPlans?.weekly?.trialDays != null && (
                    <span className="pw-trial-pill shell-only">
                      {t("paywall.playTrial", { days: playPlans.weekly.trialDays })}
                    </span>
                  )}
                </div>
                <div className="pw-price">
                  <span className="pw-price-main web-only">{t("paywall.weeklyPrice")}</span>
                  <span className="pw-price-main shell-only" data-play-price="weekly">
                    {playPlans?.weekly?.price ?? pending}
                  </span>
                  <span className="pw-price-per">{t("paywall.weeklyPer")}</span>
                </div>
                <div className="pw-note web-only">{t("paywall.weeklyNote")}</div>
                {playPlans?.weekly && (
                  <div className="pw-note shell-only">
                    {playPlans.weekly.trialDays != null
                      ? t("paywall.playWeeklyNoteTrial", {
                          days: playPlans.weekly.trialDays,
                          price: playPlans.weekly.price,
                        })
                      : t("paywall.playWeeklyNote", { price: playPlans.weekly.price })}
                  </div>
                )}
              </button>
            </div>

            <ul className="pw-benefits">
              <li>{t("paywall.benefitOutfits")}</li>
              <li>{t("paywall.benefitTryon")}</li>
              <li>{t("paywall.benefitPacking")}</li>
              <li>{t("paywall.benefitWardrobe")}</li>
              <li>{t("paywall.benefitCancel")}</li>
            </ul>

            {error && <div className="pw-error">{t(error)}</div>}
            {play.state === "unavailable" && (
              <div className="pw-error shell-only">{t("paywall.playUnavailable")}</div>
            )}

            <button
              type="button"
              className="pw-cta web-only"
              onClick={onContinue}
              disabled={submitting}
            >
              {submitting ? t("paywall.openingCheckout") : t("paywall.continueCta")}
            </button>
            <button
              type="button"
              className="pw-cta shell-only"
              onClick={onBuyInApp}
              disabled={
                submitting ||
                restoring ||
                checking ||
                !(selected === "annual" ? playPlans?.annual : playPlans?.weekly)
              }
            >
              {checking
                ? t("paywall.restoring")
                : submitting
                  ? t("paywall.playOpening")
                  : t("paywall.continueCta")}
            </button>

            <p className="pw-disclosure web-only">{t("paywall.disclosure")}</p>
            <p className="pw-disclosure shell-only">{t("paywall.playDisclosure")}</p>

            {/* Google Play asks for a way to get back a subscription already
                paid for with this Google account (a new phone, a reinstall). */}
            <button
              type="button"
              className="pw-signout shell-only"
              onClick={onRestore}
              disabled={restoring || checking || submitting || play.state !== "ready"}
            >
              {restoring ? t("paywall.restoring") : t("paywall.restore")}
            </button>

            <div className="pw-foot">
              <Link href="/terms" className="pw-foot-link">
                {t("paywall.terms")}
              </Link>
              <span aria-hidden="true">·</span>
              <Link href="/privacy" className="pw-foot-link">
                {t("paywall.privacy")}
              </Link>
            </div>

            <button
              type="button"
              className="pw-signout"
              onClick={onSignOut}
              disabled={signingOut}
            >
              {t("paywall.switchAccount")}
            </button>
          </main>
        </div>
      </div>
    </>
  );
}

// Colours come from the --lobby-* tokens in globals.css, which carry the
// dark mode. Shadows and the corner vignette stay black in both modes.
const PAYWALL_CSS = `
  .paywall-shell {
    position: fixed; inset: 0;
    background: rgb(var(--lobby-ground));
    color: rgb(var(--lobby-ink));
    /* The app's DM Sans (next/font in layout.tsx). This asked for 'Inter',
       which is never loaded, so phones drew it in their system font. */
    font-family: var(--font-sans), system-ui, sans-serif;
    overflow-y: auto;
    z-index: 50;
  }
  /* Backdrop layers are FIXED, not absolute — the shell scrolls when
     the card is taller than the viewport (small phones), and an
     absolute inset-0 layer only covers the first viewport-height,
     leaving white below the fold. Fixed pins them to the viewport
     for the whole scroll. */
  .paywall-wall {
    position: fixed; inset: 0;
    opacity: 0.36;
    filter: saturate(0.85);
  }
  /* The damask is greyscale: dark mode draws its negative. */
  .dark .paywall-wall { filter: invert(1); }
  .paywall-vignette {
    position: fixed; inset: 0;
    background:
      radial-gradient(ellipse at 50% 28%, rgb(var(--lobby-glow) / 0.75) 0%, transparent 60%),
      radial-gradient(ellipse at center, transparent 50%, rgba(0,0,0,0.28) 100%);
    pointer-events: none;
  }

  .paywall-content {
    position: relative;
    min-height: 100%;
    display: flex; flex-direction: column;
    align-items: center; justify-content: center;
    /* Clear of the phone's bars when the Android app draws edge to edge
       (tests/e2e/safe-area.spec.ts). */
    padding:
      calc(clamp(28px, 5vw, 56px) + env(safe-area-inset-top, 0px))
      18px
      calc(clamp(28px, 5vw, 56px) + env(safe-area-inset-bottom, 0px));
    z-index: 2;
  }

  .paywall-card {
    width: 100%; max-width: 420px;
    background: rgb(var(--lobby-card) / 0.94);
    border: 0.5px solid rgb(var(--lobby-ink) / 0.16);
    border-radius: 20px;
    padding: clamp(24px, 4vw, 34px) clamp(22px, 4vw, 30px);
    backdrop-filter: blur(8px) saturate(105%);
    -webkit-backdrop-filter: blur(8px) saturate(105%);
    box-shadow:
      0 1px 0 var(--lobby-highlight) inset,
      0 12px 36px rgba(0,0,0,0.18);
    color: rgb(var(--lobby-ink));
  }

  .pw-title {
    font-family: 'Bodoni Moda', serif; font-weight: 400;
    font-size: clamp(26px, 4vw, 30px);
    letter-spacing: -0.01em; line-height: 1.05;
    margin: 0 0 4px;
    text-align: center;
    color: rgb(var(--lobby-ink));
  }
  .pw-sub {
    font-family: 'Bodoni Moda', serif; font-style: italic;
    font-size: 14px;
    margin: 0 0 22px;
    text-align: center;
    color: rgb(var(--lobby-ink) / 0.65);
  }

  /* Plan cards */
  .pw-plans {
    display: flex; flex-direction: column; gap: 12px;
    margin-bottom: 20px;
  }
  .pw-plan {
    appearance: none;
    text-align: left;
    width: 100%;
    background: rgb(var(--lobby-card) / 0.85);
    border: 1px solid rgb(var(--lobby-ink) / 0.18);
    border-radius: 14px;
    padding: 14px 16px;
    cursor: pointer;
    transition: border-color .14s ease, background .14s ease, transform .14s ease;
    font: inherit; color: inherit;
  }
  .pw-plan:hover {
    border-color: rgb(var(--lobby-ink) / 0.4);
    background: rgb(var(--lobby-card) / 0.95);
  }
  .pw-plan.is-selected {
    border-color: rgb(var(--lobby-ink));
    border-width: 1.5px;
    padding: 13.5px 15.5px;
    background: rgb(var(--lobby-card));
    box-shadow: 0 6px 20px rgba(0,0,0,0.08);
  }
  .pw-plan-head {
    display: flex; align-items: center; justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
  }
  .pw-plan-label {
    font-family: var(--font-sans), system-ui, sans-serif;
    font-size: 11px; font-weight: 600;
    letter-spacing: 0.18em; text-transform: uppercase;
    color: rgb(var(--lobby-ink) / 0.7);
  }
  .pw-plan.is-selected .pw-plan-label { color: rgb(var(--lobby-ink)); }
  .pw-badge {
    display: inline-block;
    background: rgb(var(--lobby-ink));
    color: rgb(var(--lobby-on-ink));
    font-size: 10px; font-weight: 600;
    letter-spacing: 0.14em; text-transform: uppercase;
    padding: 3px 8px;
    border-radius: 999px;
  }
  /* The annual card carries two pills (savings and the free trial): they
     sit together on the right and wrap under each other on a narrow phone. */
  .pw-pills {
    display: flex; flex-wrap: wrap; justify-content: flex-end;
    align-items: center; gap: 6px;
    min-width: 0;
  }
  .pw-trial-pill {
    font-size: 11px; font-weight: 500;
    letter-spacing: 0.04em;
    color: rgb(var(--lobby-ink) / 0.65);
    padding: 3px 8px;
    border: 0.5px solid rgb(var(--lobby-ink) / 0.22);
    border-radius: 999px;
  }
  .pw-price {
    display: flex; align-items: baseline; gap: 6px;
    margin: 2px 0 4px;
  }
  .pw-price-main {
    font-family: 'Bodoni Moda', serif;
    font-size: 28px; font-weight: 500;
    letter-spacing: -0.015em;
    color: rgb(var(--lobby-ink));
  }
  .pw-price-per {
    font-size: 13px;
    color: rgb(var(--lobby-ink) / 0.55);
  }
  .pw-equiv {
    font-size: 12px; font-style: italic;
    color: rgb(var(--lobby-ink) / 0.55);
    margin-bottom: 4px;
  }
  .pw-note {
    font-size: 11px; line-height: 1.4;
    color: rgb(var(--lobby-ink) / 0.55);
  }

  /* Benefits */
  .pw-benefits {
    list-style: none;
    padding: 0;
    margin: 0 0 22px;
    border-top: 0.5px solid rgb(var(--lobby-ink) / 0.12);
    padding-top: 16px;
  }
  .pw-benefits li {
    position: relative;
    padding-left: 22px;
    font-size: 13px;
    line-height: 1.6;
    color: rgb(var(--lobby-ink) / 0.78);
  }
  /* A border, not a 1.5px-tall box: the box snapped to 2 or 4 screen
     pixels row by row, so the dashes looked uneven; a border keeps one
     width on every row. */
  .pw-benefits li::before {
    content: '';
    position: absolute;
    left: 0; top: 0.6em;
    width: 12px; height: 0;
    border-top: 1.5px solid rgb(var(--lobby-ink));
  }

  /* CTA */
  .pw-cta {
    display: inline-flex; align-items: center; justify-content: center;
    width: 100%;
    height: 48px; padding: 0 18px;
    background: rgb(var(--lobby-ink));
    color: rgb(var(--lobby-on-ink));
    border: 0.5px solid rgb(var(--lobby-ink));
    border-radius: 999px;
    font-family: var(--font-sans), system-ui, sans-serif;
    font-weight: 500; font-size: 14px; letter-spacing: 0.06em;
    cursor: pointer;
    transition: background .12s ease, transform .12s ease;
  }
  .pw-cta:hover:not(:disabled) {
    background: rgb(var(--lobby-ink-hover));
    transform: translateY(-1px);
  }
  .pw-cta:disabled { opacity: 0.55; cursor: not-allowed; }

  .pw-error {
    margin-bottom: 12px;
    color: rgb(var(--lobby-error));
    font-size: 13px;
    background: rgb(var(--lobby-error) / 0.06);
    border: 0.5px solid rgb(var(--lobby-error) / 0.2);
    border-radius: 8px;
    padding: 8px 10px;
  }

  .pw-disclosure {
    margin: 16px 0 0;
    font-size: 11px; line-height: 1.55;
    color: rgb(var(--lobby-ink) / 0.55);
    text-align: center;
  }

  .pw-foot {
    margin-top: 14px; padding-top: 14px;
    border-top: 0.5px solid rgb(var(--lobby-ink) / 0.12);
    display: flex; justify-content: center; gap: 10px;
    font-size: 11px;
    color: rgb(var(--lobby-ink) / 0.55);
  }
  .pw-foot-link {
    color: rgb(var(--lobby-ink) / 0.7);
    text-decoration: underline dotted rgb(var(--lobby-ink) / 0.35);
    text-decoration-thickness: 0.5px;
    text-underline-offset: 3px;
  }
  .pw-foot-link:hover { color: rgb(var(--lobby-ink)); }

  .pw-signout {
    display: block;
    margin: 12px auto 0;
    appearance: none;
    background: none; border: none;
    font: inherit;
    font-size: 12px;
    /* 0.6, not 0.5: 0.5 measured 4.0:1 on the card, under WCAG AA. */
    color: rgb(var(--lobby-ink) / 0.6);
    text-decoration: underline;
    text-underline-offset: 3px;
    cursor: pointer;
    padding: 6px 8px;
  }
  .pw-signout:hover:not(:disabled) { color: rgb(var(--lobby-ink)); }
  .pw-signout:disabled { opacity: 0.5; cursor: default; }
  /* 44 px tap areas on a touch screen, same look: padding cancelled by a
     negative margin (the sign-out text keeps its place). */
  @media (pointer: coarse) {
    .pw-foot-link { display: inline-block; padding: 14px 7px; margin: -14px -7px; }
    .pw-signout { padding: 13px 8px; margin: 5px auto -7px; }
  }
`;
