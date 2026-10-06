import { randomBytes } from "node:crypto";
import { and, count, eq, gt, isNull, ne, or } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  accountDeletions,
  apiKeys,
  memberships,
  playgroundGrants,
  playgroundSettings,
  projects,
  users,
} from "@/db/schema";
import { contentStorageIsLive } from "@/lib/content-blob";
import { classifyFailure } from "@/lib/errors";
import { corsHeaders, error } from "@/lib/http";
import {
  digest,
  formatTimestamp,
  generateToken,
  getKeyStore,
  type KeyRecord,
} from "@/lib/keystore";
import { getPlaygroundConfig, playgroundExpiresAt } from "@/lib/playground";
import { PLAYGROUND_PROJECT_SLUG } from "@/lib/playground-project";
import {
  reconcileLedger,
  remainingSeconds,
  resolvePlaygroundAccount,
} from "@/lib/playground-ledger";
import { getSessionUser } from "@/lib/auth/session";
import { abandonKey, activateKey, prepareKey } from "@/lib/key-projections";
import { requestOriginFailure } from "@/lib/request-origin";
import { PLAYGROUND_DEFAULT_RETENTION_SECONDS } from "@/lib/retention";

type GrantOutcome =
  | { kind: "issued"; retentionSeconds: number }
  | { kind: "limited" }
  | { kind: "account_unverified" }
  | { kind: "account_deleting" }
  | { kind: "lifetime_exhausted" };

export const runtime = "nodejs";

class KeyNotPublished extends Error {}

// The contract's playground issued_scopes, in its order. store_content is
// issued only to an account that records sessions.
function playgroundScopes(storeContent: boolean) {
  const configured = process.env.PLAYGROUND_SPEAKERS;
  const valid = configured !== undefined && /^[1-8]$/.test(configured);
  if (configured !== undefined && !valid) {
    console.warn("Invalid PLAYGROUND_SPEAKERS; using default 8");
  }
  return [
    "asr",
    "mode_mt",
    `speakers_${valid ? configured : "8"}`,
    ...(storeContent ? ["store_content"] : []),
    "surface_playground",
  ].join(",");
}

function disabledOrForbidden(request: Request) {
  const config = getPlaygroundConfig();
  if (!config) return { failure: new Response(null, { status: 404 }) };
  const failure = requestOriginFailure(request, [config.origin]);
  if (failure) return { failure };
  return { config };
}

export async function OPTIONS(request: Request) {
  let access: ReturnType<typeof disabledOrForbidden>;
  try {
    access = disabledOrForbidden(request);
  } catch {
    return error(
      "configuration_error",
      "Invalid playground configuration",
      500,
    );
  }
  if ("failure" in access) return access.failure;
  if (request.headers.get("origin") !== access.config.origin) {
    return error("origin_not_allowed", "Origin is not allowed", 403);
  }
  return new Response(null, {
    status: 204,
    headers: corsHeaders(access.config.origin),
  });
}

export async function POST(request: Request) {
  let access: ReturnType<typeof disabledOrForbidden>;
  try {
    access = disabledOrForbidden(request);
  } catch {
    return error(
      "configuration_error",
      "Invalid playground configuration",
      500,
    );
  }
  if ("failure" in access) return access.failure;
  const cors = corsHeaders(access.config.origin);
  const user = await getSessionUser(request);
  if (!user)
    return Response.json(
      { error: { code: "unauthorized", message: "Unauthorized" } },
      { status: 401, headers: cors },
    );

  const db = getDb();
  const membership = (
    await db
      .select({ organizationId: memberships.organizationId })
      .from(memberships)
      .where(eq(memberships.userId, user.id))
  )[0];
  if (!membership) {
    return Response.json(
      { error: { code: "no_organization", message: "No organization" } },
      { status: 403, headers: cors },
    );
  }

  const issued = generateToken();
  const salt = randomBytes(16).toString("hex");
  const createdAt = new Date();
  const expiresAt = playgroundExpiresAt(
    createdAt,
    access.config.tokenTtlSeconds,
  );
  const stamp = formatTimestamp(createdAt);
  const expiresStamp = formatTimestamp(expiresAt);
  const record: KeyRecord = {
    key_id: issued.keyId,
    label: "playground",
    created_at: stamp,
    revoked_at: null,
    last_used_at: null,
    quota_audio_seconds: access.config.audioSeconds,
    consumed_audio_seconds: 0,
    expires_at: expiresStamp,
    // The worker enforces mode_mt and the configured speaker scope (#87). surface_playground
    // makes it store content under this key, not under project_id, which every
    // organization member can list (#103). store_content is added below only
    // when this account records sessions.
    scopes: playgroundScopes(false),
    project_id: null as string | null,
    salt,
    digest: digest(salt, issued.secret),
  };
  let retentionSeconds = 0;
  let stage: "transaction" | "key_store" | "grant_activation" = "transaction";
  try {
    const outcome = await db.transaction(async (tx): Promise<GrantOutcome> => {
      await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, user.id))
        .for("update");
      const deleting = await tx
        .select({ userId: accountDeletions.userId })
        .from(accountDeletions)
        .where(eq(accountDeletions.userId, user.id))
        .limit(1);
      if (deleting[0]) return { kind: "account_deleting" };
      await tx
        .insert(projects)
        .values({
          organizationId: membership.organizationId,
          name: "Playground",
          slug: PLAYGROUND_PROJECT_SLUG,
        })
        .onConflictDoNothing();
      const project = (
        await tx
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.organizationId, membership.organizationId),
              eq(projects.slug, PLAYGROUND_PROJECT_SLUG),
            ),
          )
      )[0];
      if (!project) throw new Error("playground project was not created");
      record.project_id = project.id;
      // The lifetime gate fails closed: no linked OAuth account means no
      // durable identity to ledger against, so refuse rather than issue.
      const account = await resolvePlaygroundAccount(tx, user.id);
      if (!account) return { kind: "account_unverified" };
      const retention = contentStorageIsLive()
        ? ((
            await tx
              .select({ value: playgroundSettings.retentionSeconds })
              .from(playgroundSettings)
              .where(
                and(
                  eq(playgroundSettings.provider, account.provider),
                  eq(
                    playgroundSettings.providerAccountId,
                    account.providerAccountId,
                  ),
                ),
              )
          )[0]?.value ?? PLAYGROUND_DEFAULT_RETENTION_SECONDS)
        : 0;
      record.scopes = playgroundScopes(retention > 0);
      const unlimited = access.config.unlimitedAccounts.has(
        `${account.provider.toLowerCase()}:${account.providerAccountId}`,
      );
      const totals = await reconcileLedger(tx, account, createdAt);
      if (unlimited) {
        record.quota_audio_seconds = null;
      } else {
        const remaining = remainingSeconds(
          access.config.lifetimeAudioSeconds,
          totals.charged,
        );
        if (remaining <= 0) return { kind: "lifetime_exhausted" };
        // Clamp to the remaining budget; without this a user close to the
        // lifetime limit would overshoot it by a full audioSeconds grant.
        record.quota_audio_seconds = Math.min(
          access.config.audioSeconds,
          remaining,
        );
        const since = new Date(createdAt.getTime() - 24 * 60 * 60 * 1000);
        // reconcileLedger above has just marked grants that ended with no
        // audio as released; those attempts are free (#154).
        const grants =
          (
            await tx
              .select({ value: count() })
              .from(apiKeys)
              .leftJoin(
                playgroundGrants,
                eq(playgroundGrants.keyId, apiKeys.keyId),
              )
              .where(
                and(
                  eq(apiKeys.projectId, project.id),
                  eq(apiKeys.createdByUserId, user.id),
                  gt(apiKeys.createdAt, since),
                  or(
                    isNull(playgroundGrants.state),
                    ne(playgroundGrants.state, "released"),
                  ),
                ),
              )
          )[0]?.value ?? 0;
        if (grants >= access.config.grantsPerDay) return { kind: "limited" };
      }
      await tx.insert(apiKeys).values({
        keyId: issued.keyId,
        projectId: project.id,
        label: "playground",
        salt,
        digest: record.digest,
        createdAt,
        createdByUserId: user.id,
      });
      await tx.insert(playgroundGrants).values({
        keyId: issued.keyId,
        provider: account.provider,
        providerAccountId: account.providerAccountId,
        quotaAudioSeconds: record.quota_audio_seconds,
        settledAudioSeconds: 0,
        expiresAt,
        state: "pending",
      });
      await prepareKey(tx, {
        keyId: issued.keyId,
        surface: "playground",
        ownerUserId: user.id,
        projectId: project.id,
      });
      return { kind: "issued", retentionSeconds: retention };
    });
    if (outcome.kind === "account_unverified") {
      return Response.json(
        {
          error: {
            code: "playground_account_unverified",
            message:
              "Playground access requires signing in with Google or GitHub.",
          },
        },
        { status: 403, headers: cors },
      );
    }
    if (outcome.kind === "account_deleting") {
      return Response.json(
        {
          error: {
            code: "account_deleting",
            message: "This account is being deleted.",
          },
        },
        { status: 409, headers: cors },
      );
    }
    if (outcome.kind === "lifetime_exhausted") {
      return Response.json(
        {
          error: {
            code: "playground_lifetime_exhausted",
            message: `You have used all ${access.config.lifetimeAudioSeconds} seconds of free playground audio for this account.`,
          },
        },
        { status: 403, headers: cors },
      );
    }
    if (outcome.kind === "limited") {
      return Response.json(
        {
          error: {
            code: "playground_grant_limit",
            message: "Playground grant limit reached",
          },
        },
        {
          status: 429,
          headers: new Headers({
            ...Object.fromEntries(cors),
            "Retry-After": "86400",
          }),
        },
      );
    }
    retentionSeconds = outcome.retentionSeconds;
    // Any failure from here leaves this committed grant pending and charged
    // until it expires, rather than handing out unaccounted usable audio, and
    // revokes the key. A create that finds a row, or an activation that finds
    // a deletion under way, publishes no token (#217).
    stage = "key_store";
    if (!(await (await getKeyStore()).createOnce(record)))
      throw new KeyNotPublished();
    stage = "grant_activation";
    const activated = await activateKey(issued.keyId, user.id, async (tx) => {
      await tx
        .update(playgroundGrants)
        .set({ state: "active" })
        .where(eq(playgroundGrants.keyId, issued.keyId));
    });
    if (!activated) throw new KeyNotPublished();
  } catch (error) {
    // #198: this catch was bare, so a live outage produced a 500 whose log line
    // said nothing at all and could not be diagnosed from outside. The stage
    // says which step failed. #221: only a fixed class is logged, never the
    // error's text, because a key-store SDK error can carry the record it was
    // sent and a SQL error the values it was bound to.
    console.error("playground_token_projection_failed", {
      stage,
      ...(error instanceof KeyNotPublished
        ? { class: "not_published" }
        : classifyFailure(error)),
    });
    if (stage !== "transaction") await abandonKey(issued.keyId);
    return Response.json(
      { error: { code: "projection_failed", message: "Unable to issue key" } },
      { status: 500, headers: cors },
    );
  }
  return Response.json(
    {
      token: issued.token,
      expires_at: expiresStamp,
      // The playground asks the worker to record only when this says so, and
      // with this retention; the key record's scopes are what the worker trusts.
      store_content: retentionSeconds > 0,
      ...(retentionSeconds > 0 ? { retention_seconds: retentionSeconds } : {}),
    },
    { status: 201, headers: cors },
  );
}
