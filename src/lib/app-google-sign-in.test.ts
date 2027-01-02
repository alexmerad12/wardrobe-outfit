import { describe, expect, it } from "vitest";
import { APP_AUTH_RETURN, appAuthRedirect, appAuthReturnPath, appReturnIntent, withReturnLink } from "./app-google-sign-in";

describe("withReturnLink", () => {
  const link = (code: string) => `${APP_AUTH_RETURN}?code=${code}&next=%2F`;

  it("remembers a new link and refuses one already used, also an older one", () => {
    const first = withReturnLink(null, link("a"));
    expect(first).not.toBeNull();
    expect(withReturnLink(first, link("a"))).toBeNull();
    const second = withReturnLink(first, link("b"));
    expect(second).not.toBeNull();
    // Android hands the old link over again next to the new one.
    expect(withReturnLink(second, link("a"))).toBeNull();
    expect(withReturnLink(second, link("b"))).toBeNull();
    expect(withReturnLink(second, link("c"))).not.toBeNull();
  });

  it("keeps the last five only", () => {
    let stored: string | null = null;
    for (const code of ["1", "2", "3", "4", "5", "6"]) stored = withReturnLink(stored, link(code));
    expect(JSON.parse(stored ?? "[]")).toEqual(["6", "5", "4", "3", "2"].map(link));
  });

  it("starts over from anything it can't read (the site kept one bare link until 2027-01-01)", () => {
    for (const stored of ["", link("a"), "{}", "null", "5", '[5, {"a": 1}]']) {
      expect(withReturnLink(stored, link("b"))).toBe(JSON.stringify([link("b")]));
    }
  });
});

describe("appAuthRedirect", () => {
  it("returns to the site's own https page, carrying the page to open next", () => {
    expect(appAuthRedirect("https://linette.app", "/")).toBe("https://linette.app/auth/app-return?next=%2F");
    expect(appAuthRedirect("https://linette.app", "/wardrobe?x=1")).toBe(
      "https://linette.app/auth/app-return?next=%2Fwardrobe%3Fx%3D1",
    );
  });

  it("never returns to a custom scheme (any app could claim it)", () => {
    expect(appAuthRedirect("https://linette.app", "/")).not.toMatch(/^app\.linette:/);
  });
});

describe("appReturnIntent", () => {
  const fallback = "https://linette.app/login?error=app_return";

  it("hands the sign-in's own parameters to the app's package only", () => {
    const intent = appReturnIntent(new URLSearchParams("next=%2Fwardrobe&code=abc-123&utm=x"), fallback);
    expect(intent).toBe(
      "intent://auth/callback?code=abc-123&next=%2Fwardrobe#Intent;scheme=app.linette;package=app.linette;S.browser_fallback_url=https%3A%2F%2Flinette.app%2Flogin%3Ferror%3Dapp_return;end",
    );
  });

  it("carries a refusal on, and works with nothing to carry", () => {
    expect(appReturnIntent(new URLSearchParams("error=access_denied&error_description=denied"), fallback)).toMatch(
      /^intent:\/\/auth\/callback\?error=access_denied&error_description=denied#Intent;.*package=app\.linette;/,
    );
    expect(appReturnIntent(new URLSearchParams(""), fallback)).toMatch(/^intent:\/\/auth\/callback#Intent;scheme=app\.linette;package=app\.linette;/);
  });
});

describe("appAuthReturnPath", () => {
  it("sends a code to the site's own callback, with the page to open next", () => {
    expect(appAuthReturnPath(`${APP_AUTH_RETURN}?code=abc-123&next=%2Fwardrobe`)).toBe("/auth/callback?code=abc-123&next=%2Fwardrobe");
    expect(appAuthReturnPath(`${APP_AUTH_RETURN}?code=abc`)).toBe("/auth/callback?code=abc&next=%2F");
  });

  it("sends a refusal or a cancel back to the sign-in page", () => {
    expect(appAuthReturnPath(`${APP_AUTH_RETURN}?error=access_denied&error_description=The+user+denied`)).toBe(
      "/login?error=The%20user%20denied",
    );
    expect(appAuthReturnPath(`${APP_AUTH_RETURN}#error=server_error`)).toBe("/login?error=server_error");
    expect(appAuthReturnPath(APP_AUTH_RETURN)).toBe("/login?error=cancelled");
  });

  it("doesn't depend on the WebView parsing a host in a non-special URL", () => {
    // Chromium before 130 parsed "app.linette://auth/callback" with an empty
    // host; the helper must read the link itself.
    const realURL = globalThis.URL;
    class OldWebViewURL extends realURL {
      get host() {
        return this.protocol === "app.linette:" ? "" : super.host;
      }
    }
    globalThis.URL = OldWebViewURL as typeof URL;
    try {
      expect(appAuthReturnPath(`${APP_AUTH_RETURN}?code=abc&next=%2F`)).toBe("/auth/callback?code=abc&next=%2F");
    } finally {
      globalThis.URL = realURL;
    }
  });

  it("ignores every other link", () => {
    for (const link of [
      null,
      undefined,
      "",
      "not a link",
      "https://linette.app/auth/callback?code=abc",
      "app.linette://auth/elsewhere?code=abc",
      "app.linette://other/callback?code=abc",
      "evil.linette://auth/callback?code=abc",
    ]) {
      expect(appAuthReturnPath(link)).toBeNull();
    }
  });
});
