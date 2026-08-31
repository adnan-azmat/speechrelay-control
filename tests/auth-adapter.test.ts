import { DrizzleAdapter } from "@auth/drizzle-adapter";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { accounts, sessions, users, verificationTokens } from "@/db/schema";
import { freshDb } from "./helpers/db";

type AuthSchema = {
  usersTable: typeof users;
  accountsTable: typeof accounts;
  sessionsTable: typeof sessions;
  verificationTokensTable: typeof verificationTokens;
};

type CompleteAdapter = Required<ReturnType<typeof DrizzleAdapter>>;

const authAdapter = vi.hoisted(() => ({
  schema: undefined as AuthSchema | undefined,
}));

vi.mock("@auth/drizzle-adapter", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@auth/drizzle-adapter")>();
  const createAdapter = original.DrizzleAdapter as unknown as (
    db: unknown,
    schema?: AuthSchema,
  ) => CompleteAdapter;
  return {
    ...original,
    DrizzleAdapter: (db: never, schema?: AuthSchema) => {
      if (authAdapter.schema === undefined) authAdapter.schema = schema;
      return createAdapter(db, schema);
    },
  };
});

vi.mock("next-auth", () => ({
  default: () => ({ handlers: {}, auth: () => undefined }),
}));
vi.mock("next-auth/providers/github", () => ({ default: () => ({}) }));
vi.mock("next-auth/providers/google", () => ({ default: () => ({}) }));

async function configuredAdapter() {
  const { db } = await freshDb();
  expect(authAdapter.schema).toEqual({
    usersTable: users,
    accountsTable: accounts,
    sessionsTable: sessions,
    verificationTokensTable: verificationTokens,
  });
  return {
    adapter: DrizzleAdapter(db, authAdapter.schema) as CompleteAdapter,
    db,
  };
}

beforeAll(async () => {
  await freshDb();
  await import("@/lib/auth/auth");
});

describe("Auth.js Drizzle adapter", () => {
  it("creates and retrieves users through the configured schema", async () => {
    const { adapter } = await configuredAdapter();
    const user = await adapter.createUser({
      id: "user-1",
      name: "One",
      email: "one@example.test",
      emailVerified: null,
      image: null,
    });

    await expect(adapter.getUser(user.id)).resolves.toEqual(user);
  });

  it("finds a linked OAuth account's user", async () => {
    const { adapter } = await configuredAdapter();
    const user = await adapter.createUser({
      id: "user-2",
      name: null,
      email: "two@example.test",
      emailVerified: null,
      image: null,
    });
    await adapter.linkAccount({
      userId: user.id,
      type: "oauth",
      provider: "google",
      providerAccountId: "google-user-2",
    });

    await expect(
      adapter.getUserByAccount({
        provider: "google",
        providerAccountId: "google-user-2",
      }),
    ).resolves.toEqual(user);
  });

  it("rejects account lookups when the schema argument is omitted", async () => {
    const { db } = await freshDb();
    const adapter = DrizzleAdapter(db) as CompleteAdapter;

    await expect(
      adapter.getUserByAccount({
        provider: "google",
        providerAccountId: "missing",
      }),
    ).rejects.toThrow();
  });

  it("round-trips database sessions with their user", async () => {
    const { adapter } = await configuredAdapter();
    const user = await adapter.createUser({
      id: "user-3",
      name: "Three",
      email: "three@example.test",
      emailVerified: null,
      image: null,
    });
    const expires = new Date("2030-01-01T00:00:00.000Z");
    await adapter.createSession({
      sessionToken: "session-3",
      userId: user.id,
      expires,
    });

    await expect(adapter.getSessionAndUser("session-3")).resolves.toEqual({
      session: { sessionToken: "session-3", userId: user.id, expires },
      user,
    });
  });
});
