import { getDb } from "@/db/client";
import { memberships, organizations, projects } from "@/db/schema";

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
    const slug = suffix === 0 ? base : `${base}-${suffix}`;
    try {
      await getDb().transaction(async (tx) => {
        const [org] = await tx
          .insert(organizations)
          .values({ name: `${base}'s organization`, slug })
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
