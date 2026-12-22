"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { GoogleSignInBlock } from "@/components/google-sign-in-block";
import { ConfirmEmailStep } from "@/components/confirm-email-step";
import { AuthShell } from "@/components/auth-shell";
import { PasswordInput } from "@/components/password-input";
import { useLocale } from "@/lib/i18n/use-locale";
import { authErrorKey } from "@/lib/auth-error";

export default function SignUpPage() {
  const router = useRouter();
  const { t } = useLocale();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [checkEmail, setCheckEmail] = useState(false);

  function openApp() {
    router.push("/onboarding");
    router.refresh();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (password.length < 8) {
      setError(t("auth.passwordRequirement"));
      return;
    }

    setLoading(true);
    const supabase = createClient();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
    });

    if (error) {
      // Localized mapping — raw Supabase prose is English-only (audit D).
      setError(t(authErrorKey(error.message)));
      setLoading(false);
      return;
    }

    // If email confirmation is OFF, the user is already logged in.
    if (data.session) {
      openApp();
      return;
    }

    // An email that already has an account: with confirmation on, Supabase
    // answers as if it had signed up, but with no identity and without
    // sending anything. The person would wait for a code that never comes.
    if (data.user?.identities?.length === 0) {
      setError(t("auth.errAlreadyRegistered"));
      setLoading(false);
      return;
    }

    // Otherwise, Supabase emailed a code.
    setCheckEmail(true);
    setLoading(false);
  }

  if (checkEmail) {
    return (
      <AuthShell eyebrow="Your AI stylist">
        <ConfirmEmailStep
          email={email}
          password={password}
          onConfirmed={openApp}
          onBack={() => setCheckEmail(false)}
        />
      </AuthShell>
    );
  }

  return (
    <AuthShell eyebrow="Your AI stylist">
      <h2>{t("auth.createYourAccount")}</h2>
      <p className="auth-sub">{t("auth.wardrobeTagline")}</p>

      <GoogleSignInBlock next="/" />

      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label htmlFor="email" className="block mb-1.5">{t("auth.email")}</label>
          <input
            id="email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>

        <div>
          <label htmlFor="password" className="block mb-1.5">{t("auth.password")}</label>
          <PasswordInput
            id="password"
            required
            minLength={8}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <p className="mt-1.5 text-[11px] opacity-65">{t("auth.passwordHint")}</p>
        </div>

        {error && (
          <p className="auth-error" role="alert">{error}</p>
        )}

        <button type="submit" disabled={loading} className="auth-primary">
          {loading ? t("auth.creatingAccount") : t("auth.createAccount")}
        </button>
      </form>

      <p className="auth-foot-note">
        {t("auth.alreadyHaveAccount")}{" "}
        <Link href="/login" className="auth-link">{t("auth.signIn")}</Link>
      </p>

      <p className="auth-terms">
        {t("auth.termsPrefix")}
        <Link href="/terms">{t("auth.termsLink")}</Link>
        {t("auth.termsAnd")}
        <Link href="/privacy">{t("auth.privacyLink")}</Link>
        {t("auth.termsSuffix")}
      </p>
    </AuthShell>
  );
}
