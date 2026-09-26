import {
  bigint,
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
const times = {
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
};
export const plans = pgTable("plans", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  monthlyAudioSeconds: bigint("monthly_audio_seconds", { mode: "bigint" }),
  maxConcurrentSessions: integer("max_concurrent_sessions"),
  ...times,
});
export const users = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name"),
  email: text("email").notNull().unique(),
  emailVerified: timestamp("emailVerified", { withTimezone: true }),
  image: text("image"),
});
// A row survives a failed account deletion so the retention cron can finish
// the same deletion after the blob store recovers. It is removed with the user
// only after every owned content prefix has been physically emptied.
export const accountDeletions = pgTable("account_deletions", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
});
export const accounts = pgTable(
  "accounts",
  {
    userId: text("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("providerAccountId").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (t) => [primaryKey({ columns: [t.provider, t.providerAccountId] })],
);
export const sessions = pgTable("sessions", {
  sessionToken: text("sessionToken").primaryKey(),
  userId: text("userId")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { withTimezone: true }).notNull(),
});
export const verificationTokens = pgTable(
  "verification_tokens",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })],
);
export const organizations = pgTable("organizations", {
  id: uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  planCode: text("plan_code")
    .notNull()
    .default("free")
    .references(() => plans.code),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  stripeCustomerId: text("stripe_customer_id").unique(),
  stripeSubscriptionId: text("stripe_subscription_id"),
  subscriptionStatus: text("subscription_status"),
});
export const billingEvents = pgTable("billing_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
export const apiAccessWaitlist = pgTable("api_access_waitlist", {
  email: text("email").primaryKey(),
  // Name and organization were added by #155; the owner asked for name and
  // email required and organization optional. Legacy rows (email only) carry
  // the empty string, which the endpoint never accepts for a new signup.
  name: text("name").notNull(),
  organization: text("organization"),
  companyOrUseCase: text("company_or_use_case"),
  needsFourSpeakers: boolean("needs_four_speakers").notNull().default(false),
  source: text("source").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
export const rateLimitSalt = pgTable(
  "rate_limit_salt",
  {
    id: integer("id").primaryKey(),
    salt: text("salt").notNull(),
  },
  (t) => [check("rate_limit_salt_single_row", sql`${t.id} = 1`)],
);
export const rateLimitHits = pgTable(
  "rate_limit_hits",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    bucket: text("bucket").notNull(),
    clientHash: text("client_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("rate_limit_hits_lookup").on(t.bucket, t.clientHash, t.createdAt),
    index("rate_limit_hits_created_at").on(t.createdAt),
  ],
);
export const memberships = pgTable(
  "memberships",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    ...times,
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.userId] })],
);
export const projects = pgTable(
  "projects",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    contentRetentionSeconds: integer("content_retention_seconds")
      .notNull()
      .default(0),
  },
  (t) => [
    unique().on(t.organizationId, t.slug),
    check(
      "projects_content_retention_choice",
      sql`${t.contentRetentionSeconds} in (0, 604800, 2592000, 7776000)`,
    ),
  ],
);
export const projectEntitlements = pgTable(
  "project_entitlements",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    activatedAt: timestamp("activated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.code] })],
);
export const apiKeys = pgTable("api_keys", {
  keyId: text("key_id").primaryKey(),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  label: text("label").notNull(),
  salt: text("salt").notNull(),
  digest: text("digest").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  createdByUserId: text("created_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
});

// This table counts demand and stores no IP address, user agent, or email because
// the count does not need to identify anyone. userId is recorded only for an
// already-valid dashboard session; it is nullable because signed-out arrivals matter most.
export const playgroundAttempts = pgTable("playground_attempts", {
  id: uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  reason: text("reason").notNull(),
  userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// The lifetime free-tier ledger. Keyed on the OAuth provider's stable account
// id, never on the email address: a user can change their Google/GitHub email
// and would otherwise look like a brand-new account. Deliberately carries NO
// foreign key to users — deleting and recreating the user row must NOT reset
// the lifetime budget, which is the whole point of the gate (speechrelay#74).
export const playgroundLedger = pgTable(
  "playground_ledger",
  {
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    consumedAudioSeconds: doublePrecision("consumed_audio_seconds")
      .notNull()
      .default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.providerAccountId] })],
);

// One row per playground key ever issued, so consumption can be reconciled back
// to the account that caused it after the key itself has expired. Also carries
// no foreign key to users, for the same reason as the ledger.
// State is pending, active, or settled; pending and active grants reserve their
// unredeemed quota until expiry because pending is assumed usable. A NULL expiry
// is already past, so legacy rows reserve nothing rather than retroactively
// reducing availability.
export const playgroundGrants = pgTable("playground_grants", {
  keyId: text("key_id").primaryKey(),
  provider: text("provider").notNull(),
  providerAccountId: text("provider_account_id").notNull(),
  grantedAt: timestamp("granted_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  quotaAudioSeconds: doublePrecision("quota_audio_seconds"),
  settledAudioSeconds: doublePrecision("settled_audio_seconds")
    .notNull()
    .default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  state: text("state").notNull().default("active"),
});

// Carries no foreign key to users for the same reason as playground_ledger:
// deleting and recreating the user row must not silently reset a stored
// preference about someone's own recordings. The 2592000 default is the decided
// 30-day playground default. The check is a second, independent gate on the
// fixed set, so a bug in application code cannot write a duration that nothing
// published promises.
export const playgroundSettings = pgTable(
  "playground_settings",
  {
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    retentionSeconds: integer("retention_seconds").notNull().default(2592000),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.provider, t.providerAccountId] }),
    check(
      "playground_settings_retention_choice",
      sql`${t.retentionSeconds} in (0, 604800, 2592000, 7776000)`,
    ),
  ],
);

// key_id carries no foreign key because a session can be created by a playground
// grant or by an API key. Those live in two different tables, and the record
// must outlive the key either way.
//
// retention_seconds and expires_at preserve the original promise, while the
// current setting can shorten it: lowering means keep less data and applies to
// existing sessions. Raising never extends content beyond the shorter lifetime
// a user was already told it had.
//
// 0 is deliberately not in this table's allowed set. "Off" means no row is
// written at all, not a row with a zero window.
//
// deleted_at marks a user deletion request. The content columns are cleared at
// the same time, but the row itself stays so billing usage records remain
// reconcilable, which is what the published policy promises.
export const storedSessions = pgTable(
  "stored_sessions",
  {
    sessionId: text("session_id").primaryKey(),
    surface: text("surface").notNull(),
    keyId: text("key_id").notNull(),
    provider: text("provider"),
    providerAccountId: text("provider_account_id"),
    projectId: uuid("project_id").references(() => projects.id, {
      onDelete: "cascade",
    }),
    mode: text("mode").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }).notNull(),
    audioSeconds: doublePrecision("audio_seconds").notNull().default(0),
    audioBlobPath: text("audio_blob_path"),
    // JSONL keeps speaker diarization intact; flattening it at write time would
    // discard the product's multi-talker differentiator with no way to recover it.
    transcriptJsonl: text("transcript_jsonl"),
    retentionSeconds: integer("retention_seconds").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...times,
  },
  (t) => [
    index("stored_sessions_playground").on(
      t.provider,
      t.providerAccountId,
      t.startedAt,
    ),
    index("stored_sessions_project").on(t.projectId, t.startedAt),
    index("stored_sessions_expires_at").on(t.expiresAt),
    check(
      "stored_sessions_owner_shape",
      sql`(${t.surface} = 'playground' and ${t.provider} is not null and ${t.providerAccountId} is not null and ${t.projectId} is null)
          or (${t.surface} = 'api' and ${t.projectId} is not null and ${t.provider} is null and ${t.providerAccountId} is null)`,
    ),
    check(
      "stored_sessions_retention_choice",
      sql`${t.retentionSeconds} in (604800, 2592000, 7776000)`,
    ),
  ],
);

// Durable intent to physically delete blob content, written in the same
// transaction that hides the content and before any Azure call, so a failed or
// interrupted deletion is retried rather than forgotten (#104). session_id ''
// means every session under the owner prefix (account-content erasure).
//
// A row is complete only when a pass at or after settle_after finds nothing
// left under the prefix: a worker can still upload a session that was in flight
// when deletion was requested. Rows are kept after completion so session sync
// never re-lists an erased owner.
export const contentDeletions = pgTable(
  "content_deletions",
  {
    owner: text("owner").notNull(),
    sessionId: text("session_id").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    settleAfter: timestamp("settle_after", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.owner, t.sessionId] }),
    index("content_deletions_pending").on(t.completedAt, t.owner),
  ],
);

// Single-row cursor for the daily retention sweep's unsynced-content scan. The
// per-run owner cap bounds work; rotating from the last owner keeps every owner
// covered across runs instead of always rescanning the first batch.
export const contentSweepState = pgTable("content_sweep_state", {
  id: text("id").primaryKey(),
  ownerCursor: text("owner_cursor").notNull().default(""),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Where a bounded history or retention scan of one owner/tier directory left
 * off (#212, #215). The continuation token is Azure's opaque marker for the
 * next page not yet fetched; `page_entries` is the fetched page being worked
 * through and `page_index` the first entry without a durable decision, so a
 * crash or a spent budget resumes the exact entry instead of re-listing. The
 * two purposes share the table but never a cursor. Owner ids are polymorphic
 * (a playground key id or an API project id), so there is deliberately no
 * foreign key: authorization is rechecked from the source tables on every
 * claim and commit, never read from here. The SQL is the reviewed design in
 * `docs/designs/history-continuation.md`; change it only through that review.
 */
export const contentScanProgress = pgTable(
  "content_scan_progress",
  {
    purpose: text("purpose").notNull(),
    storageIdentity: text("storage_identity").notNull(),
    ownerKind: text("owner_kind").notNull(),
    ownerId: text("owner_id").notNull(),
    tier: text("tier").notNull(),
    generation: bigint("generation", { mode: "number" }).notNull().default(0),
    continuationToken: text("continuation_token"),
    restartRequired: boolean("restart_required").notNull().default(false),
    pageEntries: jsonb("page_entries"),
    pageNextToken: text("page_next_token"),
    pageIndex: integer("page_index").notNull().default(0),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    nextScanAt: timestamp("next_scan_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastServedAt: timestamp("last_served_at", { withTimezone: true }),
    leaseId: uuid("lease_id"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({
      name: "content_scan_progress_pk",
      columns: [t.purpose, t.storageIdentity, t.ownerKind, t.ownerId, t.tier],
    }),
    check(
      "content_scan_progress_purpose",
      sql`${t.purpose} IN ('history', 'retention')`,
    ),
    check(
      "content_scan_progress_storage_identity",
      sql`${t.storageIdentity} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "content_scan_progress_owner_kind",
      sql`${t.ownerKind} IN ('playground', 'api')`,
    ),
    check("content_scan_progress_tier", sql`${t.tier} IN ('7d', '30d', '90d')`),
    check("content_scan_progress_generation", sql`${t.generation} >= 0`),
    check("content_scan_progress_page_index", sql`${t.pageIndex} >= 0`),
    check(
      "content_scan_progress_lease",
      sql`(${t.leaseId} IS NULL) = (${t.leaseUntil} IS NULL)`,
    ),
    check(
      "content_scan_progress_page",
      sql`(${t.pageEntries} IS NULL AND ${t.pageIndex} = 0 AND ${t.pageNextToken} IS NULL)
        OR (${t.pageEntries} IS NOT NULL AND jsonb_typeof(${t.pageEntries}) = 'array'
          AND jsonb_array_length(${t.pageEntries}) <= 25
          AND ${t.pageIndex} <= jsonb_array_length(${t.pageEntries}))`,
    ),
    index("content_scan_schedule").on(
      t.purpose,
      t.storageIdentity,
      t.lastServedAt,
    ),
  ],
);

/**
 * A directory a scan could not yet decide (missing, malformed, oversized,
 * mismatched or transiently unreadable). The row exists before the page index
 * moves past the entry, so no directory is skipped, and a bad directory cannot
 * pin the page. Only a bounded reason code is stored, never an exception.
 */
export const contentScanRetry = pgTable(
  "content_scan_retry",
  {
    purpose: text("purpose").notNull(),
    storageIdentity: text("storage_identity").notNull(),
    ownerKind: text("owner_kind").notNull(),
    ownerId: text("owner_id").notNull(),
    tier: text("tier").notNull(),
    blobPrefix: text("blob_prefix").notNull(),
    sessionId: text("session_id"),
    reason: text("reason").notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", {
      withTimezone: true,
    }).notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(),
    lastSeenGeneration: bigint("last_seen_generation", {
      mode: "number",
    }).notNull(),
  },
  (t) => [
    primaryKey({
      name: "content_scan_retry_pk",
      columns: [
        t.purpose,
        t.storageIdentity,
        t.ownerKind,
        t.ownerId,
        t.tier,
        t.blobPrefix,
      ],
    }),
    foreignKey({
      name: "content_scan_retry_progress_fk",
      columns: [t.purpose, t.storageIdentity, t.ownerKind, t.ownerId, t.tier],
      foreignColumns: [
        contentScanProgress.purpose,
        contentScanProgress.storageIdentity,
        contentScanProgress.ownerKind,
        contentScanProgress.ownerId,
        contentScanProgress.tier,
      ],
    }).onDelete("cascade"),
    check(
      "content_scan_retry_reason",
      sql`${t.reason} IN ('missing', 'malformed', 'oversized', 'transient', 'owner_mismatch')`,
    ),
    check("content_scan_retry_attempts", sql`${t.attempts} >= 0`),
    index("content_scan_retry_due").on(
      t.purpose,
      t.storageIdentity,
      t.nextAttemptAt,
    ),
  ],
);

/**
 * One row per key id that may be in the worker's key store, kept after the
 * account is gone (#217). It has no foreign keys on purpose: account deletion
 * removes `api_keys` rows, and the fence must still know the key so a late
 * write cannot publish it. Nothing leaves `revoked`, so a key id is never
 * published twice. `revoke_stamp` is fixed once, so every retry writes the
 * same `revoked_at`. `last_error_class` is `classifyFailure`'s fixed class,
 * never a message.
 */
export const keyProjections = pgTable(
  "key_projections",
  {
    keyId: text("key_id").primaryKey(),
    surface: text("surface").notNull(),
    state: text("state").notNull(),
    ownerUserId: text("owner_user_id"),
    projectId: uuid("project_id"),
    revokeStamp: text("revoke_stamp"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    lastErrorClass: text("last_error_class"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      "key_projections_surface",
      sql`${t.surface} in ('api', 'playground')`,
    ),
    check(
      "key_projections_state",
      sql`${t.state} in ('prepared', 'active', 'revoke_pending', 'revoked')`,
    ),
    check(
      "key_projections_revoke_stamp",
      sql`(${t.state} in ('revoke_pending', 'revoked')) = (${t.revokeStamp} is not null)`,
    ),
    index("key_projections_due")
      .on(t.nextAttemptAt)
      .where(sql`${t.state} in ('prepared', 'revoke_pending')`),
    index("key_projections_owner")
      .on(t.ownerUserId)
      .where(sql`${t.ownerUserId} is not null`),
  ],
);
