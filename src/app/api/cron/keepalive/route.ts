import * as Sentry from "@sentry/nextjs";
import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { PHOTO_BUCKET } from "@/lib/item-photos";
import { createAdminClient } from "@/lib/supabase/admin";

// Keep-alive (vercel.json "crons", every 3 hours). The Supabase project runs
// on the FREE plan, which pauses a project that gets too little database
// activity in a week: the whole app was found down on 2026-10-09 and
// restored on 2026-10-15. Until 2026-12-07 this ran once a day with one
// read, and Supabase still warned it would pause the project: its docs ask
// for "a few user requests to the database each day", and its own counts
// for December 2-7 showed that single request a day and nothing else.
// Each run now makes four ordinary read-only requests, as the server and as
// a signed-out visitor, through the database, sign-in and storage APIs.
//
// Vercel sends `Authorization: Bearer $CRON_SECRET`; anything else is
// refused. The path is in the middleware PUBLIC_PATHS (no user session).
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const admin = createAdminClient();
  const visitor = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );

  const [server, signedOut, auth, storage] = await Promise.all([
    admin.from("user_preferences").select("user_id", { count: "exact" }).limit(1),
    // RLS shows a signed-out visitor no rows: the query still runs.
    visitor.from("user_preferences").select("user_id").limit(1),
    admin.auth.admin.listUsers({ page: 1, perPage: 1 }),
    admin.storage.from(PHOTO_BUCKET).list("", { limit: 1 }),
  ]);

  const failed = Object.entries({ server, signedOut, auth, storage }).flatMap(
    ([name, result]) => (result.error ? [`${name}: ${result.error.message}`] : [])
  );
  if (failed.length > 0) {
    const message = `[keepalive] Supabase ping failed (${failed.join("; ")})`;
    console.error(message);
    // A silent failure here ends with the whole app paused a week later.
    Sentry.captureMessage(message, "error");
    return NextResponse.json({ ok: false, failed: failed.length }, { status: 500 });
  }
  return NextResponse.json({ ok: true, accounts: server.count, requests: 4 });
}
