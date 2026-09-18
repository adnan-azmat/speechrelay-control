import { ClientSecretCredential } from "@azure/identity";
import {
  BlobSASPermissions,
  BlobServiceClient,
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
  readText(blobName: string, maxBytes?: number): Promise<string | null>;
  /** Every blob name under a prefix, at any depth. */
  listBlobNames(prefix: string): Promise<string[]>;
  /** Deletes a blob and its snapshots; a missing blob is not an error. */
  deleteBlob(blobName: string): Promise<void>;
  /** A read-only HTTPS URL for exactly this blob, served as an attachment. */
  signReadUrl(
    blobName: string,
    expiresOn: Date,
    downloadName: string,
  ): Promise<string>;
}

/** The Azure-backed client, or null when the five variables are not all set. */
export function contentBlobClientFromEnv(): ContentBlobClient | null {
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
    async readText(blobName, maxBytes = MAX_CONTENT_TEXT_BYTES) {
      const blob = container.getBlobClient(blobName);
      // One call that both checks existence and reports the size, so an
      // oversized blob is rejected before anything is downloaded. Only a 404
      // is "missing"; an auth or network error must still fail the sync.
      const properties = await blob.getProperties().catch((cause: unknown) => {
        if (
          typeof cause === "object" &&
          cause !== null &&
          (cause as { statusCode?: number }).statusCode === 404
        ) {
          return null;
        }
        throw cause;
      });
      if (!properties) return null;
      if (
        maxBytes !== undefined &&
        typeof properties.contentLength === "number" &&
        properties.contentLength > maxBytes
      ) {
        throw new ContentTooLargeError();
      }
      return (await blob.downloadToBuffer()).toString("utf8");
    },
    async listBlobNames(prefix) {
      const names: string[] = [];
      for await (const blob of container.listBlobsFlat({ prefix })) {
        names.push(blob.name);
      }
      return names;
    },
    async deleteBlob(blobName) {
      await container
        .getBlobClient(blobName)
        .deleteIfExists({ deleteSnapshots: "include" });
    },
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
