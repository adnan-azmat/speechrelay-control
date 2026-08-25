import js from "@eslint/js";
import { globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";
// eslint-config-next ships a flat-config array from v16 onward, so it is spread
// directly. Do not reintroduce FlatCompat: wrapping an already-flat config makes
// eslintrc's validator walk a circular plugin graph and die with
// "Converting circular structure to JSON" before it lints anything.
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

export default tseslint.config(
  globalIgnores([".next/**", "drizzle/**", "node_modules/**"]),
  js.configs.recommended,
  // `next/core-web-vitals` already bundles `next/typescript`, which registers
  // the @typescript-eslint plugin and its recommended rules. Adding
  // `tseslint.configs.recommended` on top redefines that plugin and ESLint
  // refuses to start ("Cannot redefine plugin"). Take the TS rules from Next.
  ...nextCoreWebVitals,
  {
    files: ["src/**/*.{ts,tsx}", "tests/**/*.ts"],
    rules: {
      // Core ESLint cannot distinguish TypeScript value positions from type
      // declarations. The TypeScript compiler provides these checks instead.
      "no-unused-vars": "off",
      "no-undef": "off",
      // The control plane's database types were once unioned with `any`, which
      // silently disabled type checking on every query in the repo while
      // `tsc --noEmit` still passed. Keep this an error.
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
);
