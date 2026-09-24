import NextAuth, { type NextAuthConfig } from "next-auth";
import GitHub from "next-auth/providers/github";
import Google from "next-auth/providers/google";
import { DrizzleAdapter } from "@auth/drizzle-adapter";
import { getDb } from "@/db/client";
import { accounts, sessions, users, verificationTokens } from "@/db/schema";
import { allowedRedirect } from "@/lib/playground";
import { createUser } from "./provision";
import { configuredProviders } from "./providers";
import { withFixedTestSessions } from "./test-login";

export { createUser, provisionUser } from "./provision";

const configured = configuredProviders();

export const authConfig = {
  // This schema is mandatory: the adapter defaults use singular table names that
  // do not match this schema. authenticatorsTable is only for WebAuthn methods,
  // which this project never calls.
  adapter: withFixedTestSessions(
    DrizzleAdapter(getDb(), {
      usersTable: users,
      accountsTable: accounts,
      sessionsTable: sessions,
      verificationTokensTable: verificationTokens,
    }),
  ),
  session: { strategy: "database" },
  providers: [
    ...(configured.includes("github")
      ? [
          GitHub({
            clientId: process.env.AUTH_GITHUB_ID,
            clientSecret: process.env.AUTH_GITHUB_SECRET,
          }),
        ]
      : []),
    ...(configured.includes("google")
      ? [
          Google({
            clientId: process.env.AUTH_GOOGLE_ID,
            clientSecret: process.env.AUTH_GOOGLE_SECRET,
          }),
        ]
      : []),
  ],
  // Without these, Auth.js serves its own unbranded pages, which load provider
  // icons from authjs.dev (#163). Errors land on the same page with ?error=.
  // The playground's sign-out link reaches the /signout confirmation (#171).
  pages: { signIn: "/signin", error: "/signin", signOut: "/signout" },
  callbacks: {
    redirect: ({ url, baseUrl }) =>
      allowedRedirect(url, baseUrl, process.env.PLAYGROUND_ORIGIN),
  },
  events: {
    createUser,
  },
} satisfies NextAuthConfig;

export const { handlers, auth, signIn, signOut } = NextAuth(authConfig);
