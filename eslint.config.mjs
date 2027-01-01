import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // `_`-prefixed names mark intentionally unused values (destructuring
      // a field out to drop it, a callback argument kept for its position).
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // The Android project (docs/android-shell-plan.md): Gradle output and
    // the scripts Capacitor copies into it are not ours to lint.
    "android/**",
    // Other checkouts of this repo (git worktrees) and their builds: four of
    // them made lint read 3,746 files that are not this checkout's.
    ".claude/**",
  ]),
]);

export default eslintConfig;
