import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { AnonymousCredential, ContainerClient } from "@azure/storage-blob";
import {
  containerContentClient,
  ContentTooLargeError,
} from "@/lib/content-blob";

// #215: the page methods run the installed storage SDK over a scripted
// transport, so the marker, page size, conditions and abort signal are what
// the real client sends, not what a fake of our own interface assumes.

type Reply = {
  status: number;
  headers?: Record<string, string>;
  body?: string;
};
type Sent = { method: string; url: URL; headers: Map<string, string> };

function headers(values: Record<string, string>) {
  const map = new Map(
    Object.entries(values).map(([name, value]) => [name.toLowerCase(), value]),
  );
  const like = {
    get: (name: string) => map.get(name.toLowerCase()),
    set: (name: string, value: string | number) =>
      void map.set(name.toLowerCase(), String(value)),
    contains: (name: string) => map.has(name.toLowerCase()),
    remove: (name: string) => map.delete(name.toLowerCase()),
    rawHeaders: () => Object.fromEntries(map),
    headersArray: () => [...map].map(([name, value]) => ({ name, value })),
    headerNames: () => [...map.keys()],
    headerValues: () => [...map.values()],
    clone: () => headers(Object.fromEntries(map)),
    toJson: () => Object.fromEntries(map),
  };
  return like;
}

function scripted(replies: Reply[]) {
  const sent: Sent[] = [];
  const container = new ContainerClient(
    "https://offline.invalid/content",
    new AnonymousCredential(),
    {
      retryOptions: { maxTries: 1 },
      httpClient: {
        async sendRequest(request) {
          const requestHeaders = new Map<string, string>();
          for (const { name, value } of request.headers.headersArray())
            requestHeaders.set(name.toLowerCase(), value);
          sent.push({
            method: request.method,
            url: new URL(request.url),
            headers: requestHeaders,
          });
          const reply = replies.shift();
          if (!reply) throw new Error("unexpected request");
          return {
            request,
            status: reply.status,
            headers: headers({
              "x-ms-version": "2025-11-05",
              ...reply.headers,
            }),
            bodyAsText: reply.body ?? "",
            // Downloads read the stream; listings and errors read the text.
            readableStreamBody: Readable.from([Buffer.from(reply.body ?? "")]),
          };
        },
      },
    },
  );
  return { client: containerContentClient(container), sent };
}

const PREFIX = "content/v1/90d/owner-1/";

function listing(
  items: { prefixes?: string[]; blobs?: string[] },
  next = "",
): Reply {
  const blobs = (items.blobs ?? [])
    .map(
      (name) =>
        `<Blob><Name>${name}</Name><Properties><Content-Length>1</Content-Length><BlobType>BlockBlob</BlobType></Properties></Blob>`,
    )
    .join("");
  const prefixes = (items.prefixes ?? [])
    .map((name) => `<BlobPrefix><Name>${name}</Name></BlobPrefix>`)
    .join("");
  return {
    status: 200,
    headers: { "content-type": "application/xml" },
    body: `<?xml version="1.0" encoding="utf-8"?><EnumerationResults ServiceEndpoint="https://offline.invalid/" ContainerName="content"><Prefix>${PREFIX}</Prefix><Blobs>${prefixes}${blobs}</Blobs><NextMarker>${next}</NextMarker></EnumerationResults>`,
  };
}

const page = (continuationToken: string | null, maxPageSize = 25) => ({
  prefix: PREFIX,
  continuationToken,
  maxPageSize,
  signal: new AbortController().signal,
});

describe("session directory pages (#215)", () => {
  it("returns one service page with its marker, keeping undecodable names", async () => {
    const { client, sent } = scripted([
      listing(
        {
          prefixes: [
            `${PREFIX}s-1/`,
            `${PREFIX}%E0%A4%A/`,
            `${PREFIX}%73-1/`,
            `${PREFIX}/`,
          ],
          blobs: [`${PREFIX}stray.json`],
        },
        "marker-2",
      ),
    ]);
    expect(await client.listSessionDirectoryPage(page("marker-1"))).toEqual({
      entries: [
        { kind: "directory", sessionId: "s-1", blobPrefix: `${PREFIX}s-1/` },
        { kind: "invalid", blobPrefix: `${PREFIX}%E0%A4%A/` },
        // Not the worker's encoding of "s-1", so it cannot claim that session.
        { kind: "invalid", blobPrefix: `${PREFIX}%73-1/` },
        { kind: "invalid", blobPrefix: `${PREFIX}/` },
      ],
      nextToken: "marker-2",
    });
    expect(sent).toHaveLength(1);
    const query = sent[0]!.url.searchParams;
    expect([
      query.get("marker"),
      query.get("maxresults"),
      query.get("delimiter"),
      query.get("prefix"),
    ]).toEqual(["marker-1", "25", "/", PREFIX]);
  });

  it("treats an empty page with a marker as unfinished and an empty marker as the end", async () => {
    const { client } = scripted([
      listing({}, "marker-3"),
      listing({ prefixes: [`${PREFIX}s-9/`] }),
    ]);
    expect(await client.listSessionDirectoryPage(page(null))).toEqual({
      entries: [],
      nextToken: "marker-3",
    });
    expect(
      (await client.listSessionDirectoryPage(page("marker-3"))).nextToken,
    ).toBeNull();
  });

  it.each([
    ["a name outside the prefix", [`content/v1/90d/owner-2/s-1/`]],
    ["a nested name", [`${PREFIX}s-1/extra/`]],
    [
      "more entries than asked for",
      [`${PREFIX}a/`, `${PREFIX}b/`, `${PREFIX}c/`],
    ],
  ])(
    "refuses a page with %s instead of storing it",
    async (_name, prefixes) => {
      const { client } = scripted([listing({ prefixes }, "marker-2")]);
      await expect(
        client.listSessionDirectoryPage(page(null, 2)),
      ).rejects.toThrow("unexpected_blob_response");
    },
  );

  it("refuses an empty marker, which the SDK would answer with no request", async () => {
    const { client, sent } = scripted([]);
    await expect(client.listSessionDirectoryPage(page(""))).rejects.toThrow(
      RangeError,
    );
    await expect(client.listBlobNamePage(page(""))).rejects.toThrow(RangeError);
    expect(sent).toHaveLength(0);
  });

  it.each([0, 26, 1.5])(
    "refuses page size %s before any request",
    async (maxPageSize) => {
      const { client, sent } = scripted([]);
      await expect(
        client.listSessionDirectoryPage(page(null, maxPageSize)),
      ).rejects.toThrow(RangeError);
      await expect(
        client.listBlobNamePage(page(null, maxPageSize)),
      ).rejects.toThrow(RangeError);
      expect(sent).toHaveLength(0);
    },
  );

  it("never reports an end of listing after the signal aborts", async () => {
    // The scripted transport ignores the signal, as a slow real request can
    // finish after it: an empty final page must still not come back as EOF.
    const controller = new AbortController();
    const { client } = scripted([listing({})]);
    const late = {
      ...page(null),
      signal: controller.signal,
    };
    const reading = client.listSessionDirectoryPage(late);
    controller.abort();
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    const { client: fresh, sent } = scripted([]);
    await expect(fresh.listBlobNamePage(late)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(sent).toHaveLength(0);
  });
});

describe("blob name pages (#215)", () => {
  it("returns one flat page and refuses a foreign name or an oversized page", async () => {
    const { client, sent } = scripted([
      listing({ blobs: [`${PREFIX}s-1/manifest.json`] }, "marker-2"),
      listing({ blobs: [`content/v1/90d/owner-2/s-1/manifest.json`] }),
      listing({ blobs: [`${PREFIX}a`, `${PREFIX}b`] }),
    ]);
    expect(await client.listBlobNamePage(page("marker-1"))).toEqual({
      names: [`${PREFIX}s-1/manifest.json`],
      nextToken: "marker-2",
    });
    expect(sent[0]!.url.searchParams.get("marker")).toBe("marker-1");
    await expect(client.listBlobNamePage(page(null))).rejects.toThrow(
      "unexpected_blob_response",
    );
    await expect(client.listBlobNamePage(page(null, 1))).rejects.toThrow(
      "unexpected_blob_response",
    );
  });
});

describe("bounded text reads (#215)", () => {
  const properties = (length: number): Reply => ({
    status: 200,
    headers: { "content-length": String(length), etag: '"v1"' },
  });

  it("downloads exactly the measured bytes, pinned to the measured version", async () => {
    const { client, sent } = scripted([
      properties(5),
      {
        status: 206,
        headers: { "content-length": "5", etag: '"v1"' },
        body: "hello",
      },
    ]);
    expect(await client.readText(`${PREFIX}s-1/manifest.json`, 10)).toBe(
      "hello",
    );
    const download = sent[1]!;
    expect(download.headers.get("if-match")).toBe('"v1"');
    expect(download.headers.get("x-ms-range")).toBe("bytes=0-4");
  });

  it("fails rather than reading a blob rewritten after its size was checked", async () => {
    const { client } = scripted([
      properties(5),
      { status: 412, headers: { "x-ms-error-code": "ConditionNotMet" } },
    ]);
    await expect(
      client.readText(`${PREFIX}s-1/manifest.json`, 10),
    ).rejects.toMatchObject({ statusCode: 412 });
  });

  it.each([
    ["no length", { etag: '"v1"' }],
    ["no version", { "content-length": "5" }],
  ])("fails a read whose size check returned %s", async (_name, reply) => {
    const { client, sent } = scripted([{ status: 200, headers: reply }]);
    await expect(
      client.readText(`${PREFIX}s-1/manifest.json`, 10),
    ).rejects.toThrow("unexpected_blob_response");
    expect(sent).toHaveLength(1);
  });

  it("reports a blob deleted between the size check and the download as missing", async () => {
    const { client } = scripted([
      properties(5),
      { status: 404, headers: { "x-ms-error-code": "BlobNotFound" } },
    ]);
    expect(await client.readText(`${PREFIX}s-1/manifest.json`, 10)).toBeNull();
  });

  it("refuses an oversized blob without downloading it, and reports a missing one", async () => {
    const { client, sent } = scripted([
      properties(11),
      { status: 404, headers: { "x-ms-error-code": "BlobNotFound" } },
    ]);
    await expect(client.readText(`${PREFIX}big`, 10)).rejects.toBeInstanceOf(
      ContentTooLargeError,
    );
    expect(await client.readText(`${PREFIX}gone`, 10)).toBeNull();
    expect(sent.map((request) => request.method)).toEqual(["HEAD", "HEAD"]);
  });
});
