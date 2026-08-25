import { FileKeyStore } from "./file-store";
import { TableKeyStore } from "./table-store";
import type { KeyStore } from "./record";
import { resolve } from "node:path";

const fileStores = new Map<string, FileKeyStore>();

export async function getKeyStore(): Promise<KeyStore> {
  const backend = process.env.KEYSTORE_BACKEND ?? "file";
  if (backend === "file") {
    const path = process.env.KEYSTORE_FILE_PATH;
    if (!path)
      throw new Error("KEYSTORE_FILE_PATH is required for file backend");
    const resolvedPath = resolve(path);
    let store = fileStores.get(resolvedPath);
    if (!store) {
      store = new FileKeyStore(resolvedPath);
      fileStores.set(resolvedPath, store);
    }
    return store;
  }
  if (backend === "table") {
    const endpoint = process.env.KEYSTORE_TABLE_ENDPOINT;
    if (!endpoint) {
      throw new Error("KEYSTORE_TABLE_ENDPOINT is required for table backend");
    }
    const tableName = process.env.KEYSTORE_TABLE_NAME ?? "apikeys";
    const { TableClient } = await import("@azure/data-tables");
    return new TableKeyStore(
      TableClient.fromConnectionString(endpoint, tableName),
    );
  }
  throw new Error(
    `Unrecognized KEYSTORE_BACKEND ${JSON.stringify(backend)}; expected "file" or "table"`,
  );
}
export * from "./token";
export * from "./record";
