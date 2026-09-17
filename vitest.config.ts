import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  // Tests render the App Router pages with react-dom/server, so .tsx is
  // included and the automatic JSX runtime is used — no manual React import.
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    fileParallelism: false,
    // next-auth imports "next/server" without an extension, which Node's ESM
    // resolver rejects; inlining lets Vite resolve it, so pages that import
    // the Auth.js config can be rendered in tests.
    server: { deps: { inline: ["next-auth"] } },
  },
});
