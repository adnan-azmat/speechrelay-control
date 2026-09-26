import { readFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getKeyStore } from "@/lib/keystore";
import { FileKeyStore } from "@/lib/keystore/file-store";
import type { KeyRecord } from "@/lib/keystore/record";

describe("FileKeyStore", () => {
  it("serializes concurrent writes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "srk-file-store-"));
    const path = join(directory, "keys.json");
    process.env.KEYSTORE_BACKEND = "file";
    process.env.KEYSTORE_FILE_PATH = path;
    const records: KeyRecord[] = Array.from({ length: 20 }, (_, index) => ({
      key_id: `key-${index}`,
      label: `key ${index}`,
      created_at: "2026-08-25T00:00:00.000000+00:00",
      revoked_at: null,
      last_used_at: null,
      quota_audio_seconds: null,
      consumed_audio_seconds: 0,
      expires_at: null,
      scopes: "",
      project_id: null,
      salt: "00",
      digest: "11",
    }));

    await Promise.all(
      records.map(async (record) => (await getKeyStore()).put(record)),
    );

    const written = JSON.parse(await readFile(path, "utf8")) as KeyRecord[];
    expect(written.map((record) => record.key_id).sort()).toEqual(
      records.map((record) => record.key_id).sort(),
    );
  });

  it("preserves expiry, scopes and project attribution through a read-then-write cycle", async () => {
    const directory = await mkdtemp(join(tmpdir(), "srk-file-store-"));
    const path = join(directory, "keys.json");
    const store = new FileKeyStore(path);
    const record: KeyRecord = {
      key_id: "expiring",
      label: "playground",
      created_at: "2026-08-25T00:00:00.000000+00:00",
      revoked_at: null,
      last_used_at: null,
      quota_audio_seconds: 300,
      consumed_audio_seconds: 0,
      expires_at: "2026-08-25T00:10:00.000000+00:00",
      scopes: "asr",
      project_id: "project-123",
      salt: "00",
      digest: "11",
    };
    await store.put(record);
    await store.put({
      ...record,
      key_id: "durable",
      expires_at: null,
      scopes: "",
    });

    const written = JSON.parse(await readFile(path, "utf8")) as KeyRecord[];
    expect(written.find((item) => item.key_id === record.key_id)).toEqual(
      record,
    );
  });
});

describe("FileKeyStore fence (#217)", () => {
  const record: KeyRecord = {
    key_id: "fenced",
    label: "playground",
    created_at: "2026-08-25T00:00:00.000000+00:00",
    revoked_at: null,
    last_used_at: null,
    quota_audio_seconds: 300,
    consumed_audio_seconds: 0,
    expires_at: null,
    scopes: "",
    project_id: null,
    salt: "00",
    digest: "11",
  };
  const stamp = "2026-08-26T00:00:00.000000+00:00";
  const fresh = async () =>
    join(await mkdtemp(join(tmpdir(), "srk-file-store-")), "keys.json");

  it("creates once and never overwrites", async () => {
    const path = await fresh();
    const store = new FileKeyStore(path);
    expect(await store.createOnce(record)).toBe(true);
    expect(await store.createOnce({ ...record, salt: "ff" })).toBe(false);
    expect(await store.list()).toEqual([record]);
  });

  it("keeps a revocation of an absent key, so a late create writes nothing", async () => {
    const path = await fresh();
    const store = new FileKeyStore(path);
    await store.revoke(record.key_id, stamp);
    expect(await store.createOnce(record)).toBe(false);
    // Another key's write rewrites the file; the revocation stays bare.
    await store.put({ ...record, key_id: "other" });
    const written = JSON.parse(await readFile(path, "utf8")) as unknown[];
    expect(written[0]).toEqual({ key_id: record.key_id, revoked_at: stamp });
  });
});
