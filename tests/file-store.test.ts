import { readFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getKeyStore } from "@/lib/keystore";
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
});
