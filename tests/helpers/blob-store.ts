import type {
  BlobPageRequest,
  ContentBlobClient,
  ContentBlobPageClient,
  DirectoryEntry,
} from "@/lib/content-blob";
import { directoryEntry } from "@/lib/content-blob";

/**
 * A blob container in memory with Azure's listing shape: names in lexical
 * order and an opaque continuation marker that resumes after the last name a
 * page returned, so content added before or after that point behaves as it
 * would in the service. Hooks let a test fail or intercept a call.
 */
export class BlobStore implements ContentBlobClient, ContentBlobPageClient {
  readonly blobs = new Map<string, string>();
  readonly reads: string[] = [];
  readonly listings: Array<{ prefix: string; token: string | null }> = [];
  deletesBeforeFailure = Infinity;
  onList?: (prefix: string, token: string | null) => void;
  onRead?: (name: string) => void | Promise<void>;

  put(directory: string, manifest: Record<string, unknown> | string = "{}") {
    this.blobs.set(`${directory}audio.wav`, "RIFF");
    this.blobs.set(`${directory}transcript.jsonl`, '{"text":"hello"}');
    this.blobs.set(
      `${directory}manifest.json`,
      typeof manifest === "string" ? manifest : JSON.stringify(manifest),
    );
  }

  names(prefix: string) {
    return [...this.blobs.keys()]
      .filter((name) => name.startsWith(prefix))
      .sort();
  }

  private children(prefix: string) {
    return [
      ...new Set(
        this.names(prefix).map(
          (name) => `${prefix}${name.slice(prefix.length).split("/")[0]}/`,
        ),
      ),
    ].sort();
  }

  async listSessionDirectories(prefix: string, limit?: number) {
    this.onList?.(prefix, null);
    return this.children(prefix)
      .slice(0, limit)
      .map((blobPrefix) => ({
        sessionId: decodeURIComponent(blobPrefix.slice(prefix.length, -1)),
        blobPrefix,
      }));
  }

  async readText(blobName: string) {
    this.reads.push(blobName);
    await this.onRead?.(blobName);
    return this.blobs.get(blobName) ?? null;
  }

  async listBlobNames(prefix: string) {
    return this.names(prefix);
  }

  async deleteBlob(blobName: string) {
    if (this.deletesBeforeFailure-- <= 0) throw new Error("injected");
    this.blobs.delete(blobName);
  }

  async signReadUrl(): Promise<string> {
    throw new Error("not used here");
  }

  private page(items: string[], input: BlobPageRequest) {
    input.signal.throwIfAborted();
    this.listings.push({
      prefix: input.prefix,
      token: input.continuationToken,
    });
    this.onList?.(input.prefix, input.continuationToken);
    const after =
      input.continuationToken === null
        ? null
        : Buffer.from(input.continuationToken, "base64url").toString("utf8");
    const rest = after === null ? items : items.filter((item) => item > after);
    const page = rest.slice(0, input.maxPageSize);
    const last = page.at(-1);
    return {
      items: page,
      nextToken:
        rest.length > page.length && last !== undefined
          ? Buffer.from(last).toString("base64url")
          : null,
    };
  }

  async listSessionDirectoryPage(input: BlobPageRequest) {
    const { items, nextToken } = this.page(this.children(input.prefix), input);
    const entries: DirectoryEntry[] = items.map((blobPrefix) =>
      directoryEntry(input.prefix, blobPrefix),
    );
    return { entries, nextToken };
  }

  async listBlobNamePage(input: BlobPageRequest) {
    const { items, nextToken } = this.page(this.names(input.prefix), input);
    return { names: items, nextToken };
  }
}
