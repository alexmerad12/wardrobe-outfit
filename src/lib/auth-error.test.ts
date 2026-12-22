import { describe, expect, it } from "vitest";
import { authErrorKey } from "./auth-error";
import en from "./i18n/translations/en.json";
import fr from "./i18n/translations/fr.json";

// Supabase's own sentences, as its API sends them.
const CASES: [string, string][] = [
  ["Invalid login credentials", "auth.errInvalidCredentials"],
  ["Email not confirmed", "auth.errEmailNotConfirmed"],
  ["User already registered", "auth.errAlreadyRegistered"],
  ["Password should be at least 8 characters.", "auth.errWeakPassword"],
  ["Token has expired or is invalid", "auth.errWrongCode"],
  // A second code asked for within the minute, and the hourly email limit.
  ["For security purposes, you can only request this after 42 seconds.", "auth.errRateLimited"],
  ["email rate limit exceeded", "auth.errRateLimited"],
  ["Unable to validate email address: invalid format", "auth.errInvalidEmail"],
  ["Database error saving new user", "auth.errGeneric"],
];

describe("authErrorKey", () => {
  it.each(CASES)("%s", (message, key) => {
    expect(authErrorKey(message)).toBe(key);
  });

  it("nothing to read is the generic line", () => {
    expect(authErrorKey(null)).toBe("auth.errGeneric");
    expect(authErrorKey("")).toBe("auth.errGeneric");
  });

  it("every line exists in both languages", () => {
    for (const [, key] of CASES) {
      const name = key.replace("auth.", "") as keyof typeof en.auth;
      expect(en.auth[name], `en ${key}`).toBeTruthy();
      expect(fr.auth[name], `fr ${key}`).toBeTruthy();
    }
  });
});
