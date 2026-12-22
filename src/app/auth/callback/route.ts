import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { safeNextPath } from "@/lib/safe-next";

/**
 * OAuth callback. Supabase redirects here with ?code=... after the user
 * finishes Google/Apple/etc. sign-in. We exchange the code for a session
 * (PKCE), which sets the auth cookies. Then we redirect to wherever the
 * user was trying to go before sign-in (or home).
 *
 * Google creates an account for a new email. Until 2026-12-22 an invite gate
 * deleted those here; sign-up is open to everyone since, by email or Google.
 * It leans on Supabase's "Confirm email" being on: Supabase links a Google
 * sign-in to the account that already holds the same email, and only drops a
 * stranger's password from it when that email was never confirmed.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const next = safeNextPath(url.searchParams.get("next"));

  if (!code) {
    return NextResponse.redirect(new URL("/login?error=missing_code", url));
  }

  const supabase = await createClient();
  const { data: sessionData, error } = await supabase.auth.exchangeCodeForSession(code);

  if (error) {
    return NextResponse.redirect(
      new URL(
        `/login?error=${encodeURIComponent(error.message)}`,
        url
      )
    );
  }

  // First-time sign-in: if the user has no preferences row yet, send them
  // through onboarding instead of home so we capture language/city/gender.
  const userId = sessionData?.user?.id;
  if (userId && next === "/") {
    const { data: prefs } = await supabase
      .from("user_preferences")
      .select("user_id")
      .eq("user_id", userId)
      .maybeSingle();
    if (!prefs) {
      return NextResponse.redirect(new URL("/onboarding", url));
    }
  }

  return NextResponse.redirect(new URL(next, url));
}
