import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { projectEntitlements, projects } from "@/db/schema";

export const FOUR_SPEAKER_ENTITLEMENT = "four_speaker_sessions";

export async function activateFourSpeakerEntitlement(
  db: Db,
  projectId: string,
  organizationId: string,
) {
  const project = (
    await db
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(
          eq(projects.id, projectId),
          eq(projects.organizationId, organizationId),
        ),
      )
  )[0];
  if (!project) return false;
  await db
    .insert(projectEntitlements)
    .values({ projectId, code: FOUR_SPEAKER_ENTITLEMENT })
    .onConflictDoNothing();
  return true;
}
