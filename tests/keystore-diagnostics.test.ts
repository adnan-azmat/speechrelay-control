import { describe, expect, it } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { KeyStoreError } from "@/lib/errors";
import { FileKeyStore } from "@/lib/keystore/file-store";
import { TableKeyStore } from "@/lib/keystore/table-store";
import type { KeyRecord } from "@/lib/keystore";
import { offlineTableClient, tableError } from "./helpers/table-transport";

// Values an SDK or parser error can echo back. None matches the credential
// redactor, so only the store's own sanitising keeps them out.
const SENTINELS = {
  salt: "5e".repeat(16),
  digest: "d1".repeat(32),
  label: "sentinel-key-label",
  project: "sentinel-project-0b1c",
  email: "sentinel.person@example.test",
};
const echoed = JSON.stringify(SENTINELS);

const record: KeyRecord = {
  key_id: "a".repeat(16),
  label: SENTINELS.label,
  created_at: "2026-09-25T00:00:00.000000+00:00",
  revoked_at: null,
  last_used_at: null,
  quota_audio_seconds: null,
  consumed_audio_seconds: 0,
  expires_at: null,
  scopes: "",
  project_id: SENTINELS.project,
  salt: SENTINELS.salt,
  digest: SENTINELS.digest,
};

/** Everything a log line could print from the error, searched by name only. */
function leaked(error: unknown): string[] {
  const text = [
    String(error),
    (error as Error).stack ?? "",
    JSON.stringify(error),
    inspect(error, { depth: Infinity, showHidden: true }),
  ].join("\n");
  return Object.entries(SENTINELS)
    .filter(([, value]) => text.includes(value))
    .map(([name]) => name);
}

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the store call to fail");
}

describe("key-store failures carry only an allowlisted shape (#217)", () => {
  const tableCases = [
    {
      name: "a put answered 400 with the entity echoed",
      reply: { status: 400, body: tableError("InvalidInput", echoed) },
      run: (store: TableKeyStore) => store.put(record),
      message: "key store put failed: rejected 400",
    },
    {
      name: "a revoke answered 503",
      reply: { status: 503, body: tableError("ServerBusy", echoed) },
      run: (store: TableKeyStore) =>
        store.revoke(record.key_id, record.created_at),
      message: "key store revoke failed: service_unavailable 503",
    },
    {
      name: "a revoke whose connection resets",
      reply: {
        throws: Object.assign(new Error(echoed), { code: "ECONNRESET" }),
      },
      run: (store: TableKeyStore) =>
        store.revoke(record.key_id, record.created_at),
      message: "key store revoke failed: network",
    },
  ];

  it.each(tableCases)("Table: $name", async ({ reply, run, message }) => {
    const { client, requests } = offlineTableClient(() => reply);
    const error = await failure(() => run(new TableKeyStore(client)));

    expect(requests).toHaveLength(1);
    expect(error).toBeInstanceOf(KeyStoreError);
    expect((error as Error).message).toBe(message);
    expect((error as Error).cause).toBeUndefined();
    expect(leaked(error)).toEqual([]);
  });

  it("Table: a list that fails on its second page", async () => {
    const { client, requests } = offlineTableClient((_, index) =>
      index === 0
        ? {
            status: 200,
            body: {
              value: [{ PartitionKey: "apikey", RowKey: "a", ...record }],
            },
            headers: { "x-ms-continuation-NextPartitionKey": "apikey" },
          }
        : { status: 403, body: tableError("AuthorizationFailure", echoed) },
    );
    const error = await failure(() => new TableKeyStore(client).list());

    expect(requests).toHaveLength(2);
    expect((error as Error).message).toBe(
      "key store list failed: unauthorized 403",
    );
    expect(leaked(error)).toEqual([]);
  });

  it("File: a corrupt file is not quoted back", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "srk-diag-")), "keys.json");
    // V8's parse error quotes the ten characters before an unexpected token.
    const digest = "d1d1d1d1";
    await writeFile(path, `[{"digest":"${digest}",x}]`);
    const store = new FileKeyStore(path);

    for (const [run, operation] of [
      [() => store.list(), "list"],
      [() => store.put(record), "put"],
    ] as const) {
      const error = await failure(run);
      expect(error).toBeInstanceOf(KeyStoreError);
      expect((error as Error).message).toBe(
        `key store ${operation} failed: unknown`,
      );
      expect(inspect(error).includes(digest)).toBe(false);
    }
  });
});
