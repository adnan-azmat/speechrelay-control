import { TableClient } from "@azure/data-tables";
import { FileKeyStore } from "./file-store";
import { TableKeyStore } from "./table-store";
import type { KeyStore } from "./record";
import { resolve } from "node:path";

const fileStores = new Map<string, FileKeyStore>();

export function assertTableConnectionString(value: string): void {
  if (
    /^https?:\/\//.test(value) &&
    !value.includes("AccountName=") &&
    !value.includes("TableEndpoint=") &&
    !value.includes("AccountKey=") &&
    !value.includes("SharedAccessSignature=")
  ) {
    throw new Error(
      "KEYSTORE_TABLE_ENDPOINT is a connection string, not a URL. The worker's DICON_KEYSTORE_TABLE_ENDPOINT is a URL because the worker uses managed identity; these are two different values for the same table.",
    );
  }

  try {
    TableClient.fromConnectionString(value, "probe");
  } catch (error) {
    const sdkMessage = error instanceof Error ? error.message : String(error);
    const sdkMessageContainsInput =
      sdkMessage.includes(value) ||
      Array.from({ length: Math.max(0, value.length - 7) }, (_, index) =>
        value.slice(index, index + 8),
      ).some((substring) => sdkMessage.includes(substring));
    const message =
      "KEYSTORE_TABLE_ENDPOINT is not a usable Azure Table connection string; expected AccountName= or TableEndpoint=, and AccountKey= or SharedAccessSignature=.";

    throw new Error(
      sdkMessageContainsInput
        ? message
        : `${message} SDK reason: ${sdkMessage}`,
    );
  }
}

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
    // The Azure SDK accepts a URL here but later throws a TypeError at first use.
    // That hides a configuration error until a customer's first request returns 500.
    // Validate at startup seam so the failure names the misconfigured value shape.
    // This distinguishes the control plane connection string from the worker's URL.
    assertTableConnectionString(endpoint);
    const tableName = process.env.KEYSTORE_TABLE_NAME ?? "apikeys";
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
