"use client";

import { GoogleSignInButton } from "@/components/google-signin-button";
import { AppGoogleSignInButton, useAppGoogleSignIn } from "@/components/app-google-sign-in";
import { useLocale } from "@/lib/i18n/use-locale";

/**
 * "Continue with Google" above the form of /login and /signup, with its
 * divider. One button for both pages' purposes: Google signs an existing
 * account in and creates a new one (/auth/callback sends it to onboarding).
 *
 * The website's button, and the Android app's. Google refuses its web sign-in
 * inside the app's WebView: an app build with the browser plugin opens it in a
 * Chrome tab, and version 15 of the app, which has no plugin, shows neither
 * (src/lib/native-shell.ts, .web-only / .shell-only).
 */
export function GoogleSignInBlock({ next }: { next: string }) {
  const { t } = useLocale();
  const appGoogle = useAppGoogleSignIn();

  return (
    <>
      <div className="web-only">
        <GoogleSignInButton next={next} variant="brand" />

        <div className="auth-divider">{t("auth.or")}</div>
      </div>

      {appGoogle && (
        <div className="shell-only">
          <AppGoogleSignInButton next={next} />

          <div className="auth-divider">{t("auth.or")}</div>
        </div>
      )}
    </>
  );
}
