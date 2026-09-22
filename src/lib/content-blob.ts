import { ClientSecretCredential } from "@azure/identity";
import {
  BlobSASPermissions,
  BlobServiceClient,
  type ContainerClient,
  generateBlobSASQueryParameters,
  SASProtocol,
} from "@azure/storage-blob";

export type SessionBlobDirectory = { sessionId: string; blobPrefix: string };

// Text blobs are manifests and JSONL transcripts. A cap keeps a malformed or
// oversized blob from making the control plane allocate unbounded memory.
export const MAX_CONTENT_TEXT_BYTES = 2 * 1024 * 1024;

/** Thrown by readText when a blob is larger than the caller's cap. */
export class ContentTooLargeError extends Error {
  constructor() {
    super("content_too_large");
    this.name = "ContentTooLargeError";
  }
}

// Mirrors dicon_serve content_ship.TIERS and session_blob_prefix: content lives
// at `<prefix>/<tier>/<owner>/<session>/`, owner being the key id for playground
// content and the project id for API content.
export const CONTENT_TIERS = ["7d", "30d", "90d"];

// An issued URL stays valid until it expires even if the session is deleted
// meanwhile, unless the blob itself is already gone; keep the window short.
export const AUDIO_URL_TTL_MS = 60 * 1000;

export function contentPrefix() {
  return process.env.AZURE_CONTENT_PREFIX || "content/v1";
}

/**
 * The release keeps storage disabled until the end-to-end launch proof is
 * complete. Credentials alone are not a product capability: the release must
 * opt in explicitly so the dashboard cannot promise history early.
 */
export function contentStorageIsLive() {
  return process.env.CONTENT_STORAGE_LIVE === "true";
}

export function quoteSegment(value: string) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export interface ContentBlobClient {
  /**
   * Session directories directly under one `content/v1/<tier>/<owner>/`
   * prefix, at most `limit` of them when a limit is given.
   */
  listSessionDirectories(
    prefix: string,
    limit?: number,
  ): Promise<SessionBlobDirectory[]>;
  /**
   * UTF-8 text of one blob, or null when it does not exist. Throws
   * ContentTooLargeError when the blob exceeds `maxBytes`.
   */
  readText(
    blobName: string,
    maxBytes?: number,
    signal?: AbortSignal,
  ): Promise<string | null>;
  /** Every blob name under a prefix, at any depth. */
  listBlobNames(prefix: string): Promise<string[]>;
  /** Deletes a blob and its snapshots; a missing blob is not an error. */
  deleteBlob(blobName: string, signal?: AbortSignal): Promise<void>;
  /** A read-only HTTPS URL for exactly this blob, served as an attachment. */
  signReadUrl(
    blobName: string,
    expiresOn: Date,
    downloadName: string,
  ): Promise<string>;
}

/**
 * One page of a listing, resumable from Azure's continuation marker (#215).
 * The whole-prefix methods above lose the marker, so a caller that stops at a
 * cap starts from the beginning next time and never reaches later sessions.
 */
export type BlobPageRequest = {
  prefix: string;
  continuationToken: string | null;
  /** An integer from 1 to MAX_BLOB_PAGE_SIZE, checked before any I/O. */
  maxPageSize: number;
  signal: AbortSignal;
};

export type DirectoryEntry =
  | { kind: "directory"; sessionId: string; blobPrefix: string }
  | { kind: "invalid"; blobPrefix: string };

/**
 * `nextToken` is opaque: it belongs to this storage namespace and prefix, is
 * never a session id or the SQL history cursor, and is never logged or sent
 * to a browser. An empty page with a token is not the end of the listing.
 */
export type DirectoryPage = {
  entries: DirectoryEntry[];
  nextToken: string | null;
};

export const MAX_BLOB_PAGE_SIZE = 25;

export interface ContentBlobPageClient {
  /** Exactly one service page of session directories directly under prefix. */
  listSessionDirectoryPage(input: BlobPageRequest): Promise<DirectoryPage>;
  /** Exactly one service page of blob names under prefix, at any depth. */
  listBlobNamePage(
    input: BlobPageRequest,
  ): Promise<{ names: string[]; nextToken: string | null }>;
}

function checkPageRequest({
  prefix,
  continuationToken,
  maxPageSize,
  signal,
}: BlobPageRequest) {
  // Checked here and again after the call, not left to the transport: a page
  // read after the caller gave up must never be taken as the end of a listing.
  signal.throwIfAborted();
  if (
    !Number.isInteger(maxPageSize) ||
    maxPageSize < 1 ||
    maxPageSize > MAX_BLOB_PAGE_SIZE
  ) {
    throw new RangeError("maxPageSize must be an integer from 1 to 25");
  }
  if (!prefix.endsWith("/")) throw new RangeError("prefix must end with /");
  // The SDK treats "" as "no more pages" and makes no request, so a stored
  // empty marker would read as a finished traversal.
  if (continuationToken === "") {
    throw new RangeError("continuationToken must be null or non-empty");
  }
}

// A page larger than asked for, or a name outside the requested prefix, is not
// something the service should return. Refusing the page keeps its marker
// uncommitted and keeps a foreign path out of stored progress; truncating it
// would silently skip the entries past the cut.
class UnexpectedBlobResponseError extends Error {
  constructor() {
    super("unexpected_blob_response");
    this.name = "UnexpectedBlobResponseError";
  }
}

function isNotFound(cause: unknown) {
  return (
    typeof cause === "object" &&
    cause !== null &&
    (cause as { statusCode?: number }).statusCode === 404
  );
}

export function directoryEntry(
  prefix: string,
  blobPrefix: string,
): DirectoryEntry {
  const child = blobPrefix.slice(prefix.length);
  if (
    !blobPrefix.startsWith(prefix) ||
    !child.endsWith("/") ||
    child.indexOf("/") !== child.length - 1
  ) {
    throw new UnexpectedBlobResponseError();
  }
  const encoded = child.slice(0, -1);
  try {
    const sessionId = decodeURIComponent(encoded);
    // Only the worker's own encoding is a session directory, so two prefixes
    // (`%61bc/` and `abc/`) can never claim one session id.
    if (sessionId && quoteSegment(sessionId) === encoded)
      return { kind: "directory", sessionId, blobPrefix };
  } catch {
    // Kept as invalid rather than dropped, so the scan can record it.
  }
  return { kind: "invalid", blobPrefix };
}

/** The Azure-backed client, or null when the five variables are not all set. */
export function contentBlobClientFromEnv():
  | (ContentBlobClient & ContentBlobPageClient)
  | null {
  const account = process.env.AZURE_CONTENT_ACCOUNT;
  const clientId = process.env.AZURE_CONTENT_CLIENT_ID;
  const clientSecret = process.env.AZURE_CONTENT_CLIENT_SECRET;
  const tenantId = process.env.AZURE_CONTENT_TENANT_ID;
  if (!account || !clientId || !clientSecret || !tenantId) return null;

  const credential = new ClientSecretCredential(
    tenantId,
    clientId,
    clientSecret,
  );
  const service = new BlobServiceClient(
    `https://${account}.blob.core.windows.net`,
    credential,
  );
  const container = service.getContainerClient(
    process.env.AZURE_CONTENT_CONTAINER || "content",
  );
  return {
    ...containerContentClient(container),
    async signReadUrl(blobName, expiresOn, downloadName) {
      // The app holds a service principal, not an account key, so this is a
      // user delegation SAS bounded by the same expiry.
      const key = await service.getUserDelegationKey(new Date(), expiresOn);
      const sas = generateBlobSASQueryParameters(
        {
          containerName: container.containerName,
          blobName,
          permissions: BlobSASPermissions.parse("r"),
          protocol: SASProtocol.Https,
          expiresOn,
          contentDisposition: `attachment; filename="${downloadName}"`,
        },
        key,
        account,
      );
      return `${container.getBlobClient(blobName).url}?${sas.toString()}`;
    },
  };
}

/** Everything but signing, over one container, so tests can supply a transport. */
export function containerContentClient(
  container: ContainerClient,
): Omit<ContentBlobClient, "signReadUrl"> & ContentBlobPageClient {
  return {
    async listSessionDirectories(prefix, limit) {
      const directories: SessionBlobDirectory[] = [];
      for await (const entry of container.listBlobsByHierarchy("/", {
        prefix,
      })) {
        if (entry.kind !== "prefix") continue;
        const name = entry.name.endsWith("/")
          ? entry.name.slice(0, -1)
          : entry.name;
        const encodedSessionId = name.slice(name.lastIndexOf("/") + 1);
        try {
          directories.push({
            sessionId: decodeURIComponent(encodedSessionId),
            blobPrefix: entry.name,
          });
        } catch {
          // A malformed name is not a worker session directory.
        }
        if (limit !== undefined && directories.length >= limit) break;
      }
      return directories;
    },
    async readText(blobName, maxBytes = MAX_CONTENT_TEXT_BYTES, signal) {
      const blob = container.getBlobClient(blobName);
      // One call that both checks existence and reports the size, so an
      // oversized blob is rejected before anything is downloaded. Only a 404
      // is "missing"; an auth or network error must still fail the sync.
      const properties = await blob
        .getProperties({ abortSignal: signal })
        .catch((cause: unknown) => {
          if (isNotFound(cause)) return null;
          throw cause;
        });
      if (!properties) return null;
      // Without both the bound and the version pin are guesses; fail the read
      // rather than treat an unmeasured blob as empty.
      const length = properties.contentLength;
      const etag = properties.etag;
      if (typeof length !== "number" || !etag) {
        throw new UnexpectedBlobResponseError();
      }
      if (maxBytes !== undefined && length > maxBytes) {
        throw new ContentTooLargeError();
      }
      if (length === 0) return "";
      // The download is pinned to the ETag the size came from and to that many
      // bytes, so a blob rewritten larger after the check cannot bypass the
      // cap: the service refuses the changed blob with 412 instead.
      const body = await blob
        .downloadToBuffer(0, length, {
          abortSignal: signal,
          conditions: { ifMatch: etag },
        })
        .catch((cause: unknown) => {
          if (isNotFound(cause)) return null;
          throw cause;
        });
      return body ? body.toString("utf8") : null;
    },
    async listBlobNames(prefix) {
      const names: string[] = [];
      for await (const blob of container.listBlobsFlat({ prefix })) {
        names.push(blob.name);
      }
      return names;
    },
    async deleteBlob(blobName, signal) {
      await container
        .getBlobClient(blobName)
        .deleteIfExists({ deleteSnapshots: "include", abortSignal: signal });
    },
    async listSessionDirectoryPage(input) {
      checkPageRequest(input);
      // One iterator step is one service request; draining the element
      // iterator to a cap is what lost the marker before (#212).
      const page = await container
        .listBlobsByHierarchy("/", {
          prefix: input.prefix,
          abortSignal: input.signal,
        })
        .byPage({
          continuationToken: input.continuationToken ?? undefined,
          maxPageSize: input.maxPageSize,
        })
        .next();
      input.signal.throwIfAborted();
      if (page.done) {
        // A marker always gets an answer; no page for one is not the end.
        if (input.continuationToken !== null)
          throw new UnexpectedBlobResponseError();
        return { entries: [], nextToken: null };
      }
      const prefixes = page.value.segment.blobPrefixes ?? [];
      if (prefixes.length > input.maxPageSize)
        throw new UnexpectedBlobResponseError();
      return {
        entries: prefixes.map((entry) =>
          directoryEntry(input.prefix, entry.name),
        ),
        nextToken: page.value.continuationToken || null,
      };
    },
    async listBlobNamePage(input) {
      checkPageRequest(input);
      const page = await container
        .listBlobsFlat({ prefix: input.prefix, abortSignal: input.signal })
        .byPage({
          continuationToken: input.continuationToken ?? undefined,
          maxPageSize: input.maxPageSize,
        })
        .next();
      input.signal.throwIfAborted();
      if (page.done) {
        if (input.continuationToken !== null)
          throw new UnexpectedBlobResponseError();
        return { names: [], nextToken: null };
      }
      const names = page.value.segment.blobItems.map((item) => item.name);
      if (
        names.length > input.maxPageSize ||
        names.some((name) => !name.startsWith(input.prefix))
      ) {
        throw new UnexpectedBlobResponseError();
      }
      return { names, nextToken: page.value.continuationToken || null };
    },
  };
}
