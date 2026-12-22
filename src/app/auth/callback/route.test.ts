import { beforeEach, describe, expect, it, vi } from "vitest";

// Supabase, played: whose code it is, and whether that account has finished
// onboarding (its user_preferences row).
const state = vi.hoisted(() => ({
  user: { id: "u1", created_at: "" },
  prefs: null as { user_id: string } | null,
  error: null as { message: string } | null,
  signedOut: 0,
  deleted: [] as string[],
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      exchangeCodeForSession: async () =>
        state.error
          ? { data: { user: null, session: null }, error: state.error }
          : { data: { user: state.user, session: {} }, error: null },
      signOut: async () => {
        state.signedOut++;
        return { error: null };
      },
    },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.prefs, error: null }) }) }),
    }),
  }),
}));

// Only a gate that throws new accounts away would reach for this.
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    auth: {
      admin: {
        deleteUser: async (id: string) => {
          state.deleted.push(id);
          return { error: null };
        },
      },
    },
  }),
}));

import { GET } from "./route";

const visit = async (query: string) => {
  const res = await GET(new Request(`https://linette.app/auth/callback${query}`));
  const to = new URL(res.headers.get("location") ?? "");
  return to.pathname + to.search;
};

describe("coming back from Google", () => {
  beforeEach(() => {
    state.user = { id: "u1", created_at: new Date().toISOString() };
    state.prefs = null;
    state.error = null;
    state.signedOut = 0;
    state.deleted = [];
  });

  // Until 2026-12-22 an account created seconds ago was signed out, deleted
  // and sent to "/login?error=invite_only": sign-up was email only.
  it("a brand-new account is kept and goes to onboarding", async () => {
    expect(await visit("?code=abc")).toBe("/onboarding");
    expect(state.deleted).toEqual([]);
    expect(state.signedOut).toBe(0);
  });

  it("an account that has finished onboarding goes where it was going", async () => {
    state.prefs = { user_id: "u1" };
    expect(await visit("?code=abc")).toBe("/");
    expect(await visit("?code=abc&next=%2Fwardrobe")).toBe("/wardrobe");
  });

  it("never leaves the site", async () => {
    state.prefs = { user_id: "u1" };
    expect(await visit("?code=abc&next=https%3A%2F%2Fevil.example")).toBe("/");
  });

  it("a refused or missing code lands on the sign-in page with an error", async () => {
    expect(await visit("")).toBe("/login?error=missing_code");
    state.error = { message: "invalid flow state" };
    expect(await visit("?code=abc")).toBe("/login?error=invalid%20flow%20state");
  });
});
