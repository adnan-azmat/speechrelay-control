import NextAuth from "next-auth";
import GitHub from "next-auth/providers/github";
import Google from "next-auth/providers/google";
import { DrizzleAdapter } from "@auth/drizzle-adapter";
import { getDb } from "@/db/client";
import { accounts, sessions, users, verificationTokens } from "@/db/schema";
import { allowedRedirect } from "@/lib/playground";
import { createUser } from "./provision";

export { createUser, provisionUser } from "./provision";
export const { handlers, auth } = NextAuth({
  // This schema is mandatory: the adapter defaults use singular table names that
  // do not match this schema. authenticatorsTable is only for WebAuthn methods,
  // which this project never calls.
  adapter: DrizzleAdapter(getDb(), {
    usersTable: users,
    accountsTable: accounts,
    sessionsTable: sessions,
    verificationTokensTable: verificationTokens,
  }),
  session: { strategy: "database" },
  providers: [
    ...(process.env.AUTH_GITHUB_ID && process.env.AUTH_GITHUB_SECRET
      ? [
          GitHub({
            clientId: process.env.AUTH_GITHUB_ID,
            clientSecret: process.env.AUTH_GITHUB_SECRET,
          }),
        ]
      : []),
    ...(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET
      ? [
          Google({
            clientId: process.env.AUTH_GOOGLE_ID,
            clientSecret: process.env.AUTH_GOOGLE_SECRET,
          }),
        ]
      : []),
  ],
  callbacks: {
    redirect: ({ url, baseUrl }) =>
      allowedRedirect(url, baseUrl, process.env.PLAYGROUND_ORIGIN),
  },
  events: {
    createUser,
  },
});
