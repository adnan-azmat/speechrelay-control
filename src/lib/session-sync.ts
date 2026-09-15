import { and, eq, gte, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  memberships,
  playgroundGrants,
  projects,
  storedSessions,
} from "@/db/schema";
import {
  contentBlobClientFromEnv,
  type ContentBlobClient,
  type SessionBlobDirectory,
} from "@/lib/content-blob";
import { resolvePlaygroundAccount } from "@/lib/playground-ledger";

const MAX_RETENTION_SECONDS = 7776000;
const TIERS = ["7d", "30d", "90d"];

type Owner = {
  kind: "api" | "playground";
  id: string;
  provider: string | null;
  providerAccountId: string | null;
};

type Manifest = {
  session_id: string;
  surface: "playground" | "api";
  project_id: string | null;
  key_id: string;
  mode: string;
  started_utc: string;
  ended_utc: string;
  audio_seconds: number;
  retention_seconds: number;
};

export async function syncSessionsForUser(
  userId: string,
  client: ContentBlobClient | null = contentBlobClientFromEnv(),
): Promise<{ inserted: number }> {
  if (!client) return { inserted: 0 };
  try {
    const db = getDb();
    const account = await resolvePlaygroundAccount(db, userId);
    // Storage's 90-day retention cap means an older grant's blobs are gone.
    const cutoff = new Date(Date.now() - MAX_RETENTION_SECONDS * 1000);
    const [grants, memberProjects] = await Promise.all([
      account
        ? db
            .select({ keyId: playgroundGrants.keyId })
            .from(playgroundGrants)
            .where(
              and(
                eq(playgroundGrants.provider, account.provider),
                eq(
                  playgroundGrants.providerAccountId,
                  account.providerAccountId,
                ),
                gte(playgroundGrants.grantedAt, cutoff),
              ),
            )
        : [],
      db
        .select({ id: projects.id })
        .from(projects)
        .innerJoin(
          memberships,
          and(
            eq(memberships.organizationId, projects.organizationId),
            eq(memberships.userId, userId),
          ),
        ),
    ]);
    const owners: Owner[] = [
      ...grants.map((grant) => ({
        kind: "playground" as const,
        id: grant.keyId,
        provider: account?.provider ?? null,
        providerAccountId: account?.providerAccountId ?? null,
      })),
      ...memberProjects.map((project) => ({
        kind: "api" as const,
        id: project.id,
        provider: null,
        providerAccountId: null,
      })),
    ];
    const prefix = process.env.AZURE_CONTENT_PREFIX || "content/v1";
    const directories = await mapConcurrent(
      owners.flatMap((owner) =>
        TIERS.map((tier) => async () => ({
          owner,
          directories: await client.listSessionDirectories(
            `${prefix}/${tier}/${quoteSegment(owner.id)}/`,
          ),
        })),
      ),
      8,
    );
    // Only directories we have never materialised are worth reading. Without
    // this, every page load re-downloads a manifest and a transcript for every
    // session the account has ever recorded, which grows without bound. The
    // query deliberately ignores deletedAt: a soft-deleted row still holds the
    // session id, so a deleted session is skipped here and never re-read.
    const candidates = directories.flatMap(({ owner, directories: found }) =>
      found.map((directory) => ({ owner, directory })),
    );
    const known = new Set(
      candidates.length === 0
        ? []
        : (
            await db
              .select({ sessionId: storedSessions.sessionId })
              .from(storedSessions)
              .where(
                inArray(
                  storedSessions.sessionId,
                  candidates.map(({ directory }) => directory.sessionId),
                ),
              )
          ).map((row) => row.sessionId),
    );
    const inserts = await mapConcurrent(
      candidates
        .filter(({ directory }) => !known.has(directory.sessionId))
        .map(
          ({ owner, directory }) =>
            () =>
              syncDirectory(db, client, owner, directory),
        ),
      8,
    );
    return { inserted: inserts.filter(Boolean).length };
  } catch (cause) {
    // Azure is optional: history remains available when content sync is down.
    // The error TYPE only. A blob path carries a key_id and an exception
    // string is not a safe place to risk one, which is the same rule
    // `content_ship.py` follows on the worker side.
    console.error(
      `content_sync.failed error=${cause instanceof Error ? cause.name : "unknown"}`,
    );
    return { inserted: 0 };
  }
}

async function syncDirectory(
  db: ReturnType<typeof getDb>,
  client: ContentBlobClient,
  owner: Owner,
  directory: SessionBlobDirectory,
): Promise<boolean> {
  const manifestText = await client.readText(
    `${directory.blobPrefix}manifest.json`,
  );
  if (!manifestText) return false;
  const manifest = parseManifest(manifestText);
  if (!manifest || manifest.session_id !== directory.sessionId) return false;
  // The worker names the surface from the verified key record. A playground
  // manifest also carries its organization's Playground project for usage,
  // so project_id alone must never decide ownership (#103).
  if (
    manifest.surface !== owner.kind ||
    (owner.kind === "api" && manifest.project_id !== owner.id) ||
    (owner.kind === "playground" && manifest.key_id !== owner.id)
  ) {
    return false;
  }
  const playground = owner.kind === "playground";
  const transcript = await client.readText(
    `${directory.blobPrefix}transcript.jsonl`,
  );
  if (transcript === null) return false;
  const startedAt = new Date(manifest.started_utc);
  const endedAt = new Date(manifest.ended_utc);
  if (Number.isNaN(startedAt.valueOf()) || Number.isNaN(endedAt.valueOf()))
    return false;
  const rows = await db
    .insert(storedSessions)
    .values({
      sessionId: manifest.session_id,
      surface: owner.kind,
      keyId: manifest.key_id,
      provider: playground ? owner.provider : null,
      providerAccountId: playground ? owner.providerAccountId : null,
      projectId: playground ? null : manifest.project_id,
      mode: manifest.mode,
      startedAt,
      endedAt,
      audioSeconds: manifest.audio_seconds,
      audioBlobPath: `${directory.blobPrefix}audio.wav`,
      transcriptJsonl: transcript,
      retentionSeconds: manifest.retention_seconds,
      expiresAt: new Date(
        startedAt.valueOf() + manifest.retention_seconds * 1000,
      ),
    })
    // A conflict must not resurrect content whose deletion the user requested.
    .onConflictDoNothing({ target: storedSessions.sessionId })
    .returning({ sessionId: storedSessions.sessionId });
  return rows.length === 1;
}

function parseManifest(value: string): Manifest | null {
  try {
    const manifest = JSON.parse(value) as Partial<Manifest>;
    if (
      typeof manifest.session_id !== "string" ||
      // Manifests before schema 2 carry no surface; never guess one.
      (manifest.surface !== "playground" && manifest.surface !== "api") ||
      (manifest.project_id !== null &&
        typeof manifest.project_id !== "string") ||
      typeof manifest.key_id !== "string" ||
      typeof manifest.mode !== "string" ||
      typeof manifest.started_utc !== "string" ||
      typeof manifest.ended_utc !== "string" ||
      typeof manifest.audio_seconds !== "number" ||
      typeof manifest.retention_seconds !== "number"
    )
      return null;
    return manifest as Manifest;
  } catch {
    return null;
  }
}

function quoteSegment(value: string) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

async function mapConcurrent<T>(tasks: Array<() => Promise<T>>, limit: number) {
  const results: T[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, tasks.length) }, async () => {
      while (next < tasks.length) {
        const task = tasks[next++];
        if (task) results.push(await task());
      }
    }),
  );
  return results;
}
