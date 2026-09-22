import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { memberships, organizations, projects, users } from "@/db/schema";

export async function provisionUser(user: {
  id?: string;
  email?: string | null;
}) {
  const userId = user.id;
  if (!user.email || !userId) return;
  const base =
    user.email
      .split("@")[0]
      ?.toLowerCase()
      .replace(/[^a-z0-9-]/g, "-") || "user";
  for (let suffix = 0; ; suffix += 1) {
    // The email local part names only the slug, which is never shown; the
    // organization's displayed name is "Personal" so an address does not become
    // the first thing a new account reads about itself (#138).
    const slug = suffix === 0 ? base : `${base}-${suffix}`;
    try {
      await getDb().transaction(async (tx) => {
        // Two runs for the same user — a first sign-in and the dashboard's
        // retry on a parallel load — must not create two organizations. The
        // user row is locked so the second run sees the first run's membership.
        await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, userId))
          .for("update");
        const [existing] = await tx
          .select({ organizationId: memberships.organizationId })
          .from(memberships)
          .where(eq(memberships.userId, userId))
          .limit(1);
        if (existing) return;
        const [org] = await tx
          .insert(organizations)
          .values({ name: "Personal", slug })
          .returning();
        if (!org) throw new Error("organization creation failed");
        await tx
          .insert(memberships)
          .values({ organizationId: org.id, userId, role: "owner" });
        await tx.insert(projects).values({
          organizationId: org.id,
          name: "Default",
          slug: "default",
        });
      });
      return;
    } catch (error: unknown) {
      const code = (error as { code?: string; cause?: { code?: string } }).code;
      const causeCode = (error as { cause?: { code?: string } }).cause?.code;
      if (code === "23505" || causeCode === "23505") continue;
      throw error;
    }
  }
}

export async function createUser({
  user,
}: {
  user: { id?: string; email?: string | null };
}) {
  await provisionUser(user);
}
