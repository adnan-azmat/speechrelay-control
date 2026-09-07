import { ClientSecretCredential } from "@azure/identity";
import { BlobServiceClient } from "@azure/storage-blob";

export type SessionBlobDirectory = { sessionId: string; blobPrefix: string };

export interface ContentBlobClient {
  /** Session directories directly under one `content/v1/<tier>/<owner>/` prefix. */
  listSessionDirectories(prefix: string): Promise<SessionBlobDirectory[]>;
  /** UTF-8 text of one blob, or null when it does not exist. */
  readText(blobName: string): Promise<string | null>;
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
    async listSessionDirectories(prefix) {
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
      }
      return directories;
    },
    async readText(blobName) {
      const blob = container.getBlobClient(blobName);
      if (!(await blob.exists())) return null;
      return (await blob.downloadToBuffer()).toString("utf8");
    },
  };
}
