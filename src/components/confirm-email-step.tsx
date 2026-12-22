"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/use-locale";
import { authErrorKey } from "@/lib/auth-error";

/**
 * "Type the code we emailed you", between Create account and the app while
 * Supabase's "Confirm email" is on (scripts/auth-email/README.md).
 *
 * A code and not a link: a link opens the phone's browser, where neither the
 * Android app nor the site on an iPhone's home screen has its session, so the
 * person would finish in the wrong place.
 *
 * /signup shows it after the form. /login shows it when the password is right
 * but the email was never confirmed: the phone may close the app while its
 * owner reads the email.
 */
export function ConfirmEmailStep({
  email,
  password,
  onConfirmed,
  onBack,
}: {
  email: string;
  password: string;
  onConfirmed: () => void;
  onBack: () => void;
}) {
  const { t } = useLocale();
  const [code, setCode] = useState("");
  // Dictionary keys, never the provider's own English.
  const [error, setError] = useState<string | null>(null);
  const [sentAgain, setSentAgain] = useState(false);
  // A code works once: after it did, pressing the button again only retries
  // the password.
  const [codeAccepted, setCodeAccepted] = useState(false);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSentAgain(false);
    setBusy(true);

    const supabase = createClient();
    if (!codeAccepted) {
      const { error } = await supabase.auth.verifyOtp({ email, token: code, type: "email" });
      if (error) {
        setError(authErrorKey(error.message));
        setBusy(false);
        return;
      }
      setCodeAccepted(true);
    }

    // The password typed on this page becomes the account's. Somebody else can
    // have registered this address first, with a password of their own, and
    // never confirmed it; Supabase then keeps THEIR password when the real
    // owner signs up. For everyone else it is the same password, which
    // Supabase refuses to "change": that answer means all is well.
    const { error } = await supabase.auth.updateUser({ password });
    if (error && error.code !== "same_password") {
      setError(authErrorKey(error.message));
      setBusy(false);
      return;
    }
    onConfirmed();
  }

  async function handleResend() {
    setError(null);
    setSentAgain(false);
    setBusy(true);
    const { error } = await createClient().auth.resend({ type: "signup", email });
    if (error) setError(authErrorKey(error.message));
    else setSentAgain(true);
    setBusy(false);
  }

  return (
    <>
      <h2>{t("auth.checkInbox")}</h2>
      <p className="auth-sub">{t("auth.confirmationSent", { email })}</p>

      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label htmlFor="code" className="block mb-1.5">{t("auth.confirmationCode")}</label>
          <input
            id="code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            // The button that led here is gone, and this is the one thing to do.
            autoFocus
            value={code}
            // Pasted codes come with spaces around or inside them.
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          />
        </div>

        {error && (
          <p className="auth-error" role="alert">{t(error)}</p>
        )}
        {sentAgain && (
          <p className="text-[13px]" role="status">{t("auth.codeSentAgain")}</p>
        )}

        <button type="submit" disabled={busy} className="auth-primary">
          {t("auth.confirmCode")}
        </button>
      </form>

      <p className="auth-foot-note">
        {t("auth.noCodeYet")}{" "}
        <button type="button" onClick={handleResend} disabled={busy} className="auth-link">
          {t("auth.sendCodeAgain")}
        </button>
      </p>
      <p className="auth-foot-note">
        <button type="button" onClick={onBack} className="auth-link-subtle">
          {t("auth.useAnotherEmail")}
        </button>
      </p>
    </>
  );
}
