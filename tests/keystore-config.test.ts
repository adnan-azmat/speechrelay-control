import { TableClient } from "@azure/data-tables";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertTableConnectionString, getKeyStore } from "@/lib/keystore";

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.KEYSTORE_BACKEND;
  delete process.env.KEYSTORE_TABLE_ENDPOINT;
  delete process.env.KEYSTORE_TABLE_NAME;
  delete process.env.KEYSTORE_FILE_PATH;
});

describe("Azure Table keystore configuration", () => {
  it("accepts an account-key connection string", () => {
    expect(() =>
      assertTableConnectionString(
        "DefaultEndpointsProtocol=https;AccountName=x;AccountKey=abc;EndpointSuffix=core.windows.net",
      ),
    ).not.toThrow();
  });

  it("accepts a SAS connection string", () => {
    expect(() =>
      assertTableConnectionString(
        "TableEndpoint=https://x.table.core.windows.net/;SharedAccessSignature=sv=2024",
      ),
    ).not.toThrow();
  });

  it("rejects an account-key string the Azure SDK cannot use", () => {
    expect(() =>
      assertTableConnectionString("AccountName=x;AccountKey=abc"),
    ).toThrow(/KEYSTORE_TABLE_ENDPOINT/);
  });

  it("never quotes the SDK, even a fragment shorter than 8 characters", () => {
    vi.spyOn(TableClient, "fromConnectionString").mockImplementation(() => {
      throw new TypeError("Invalid URL: s3cr7");
    });
    const probe = () =>
      assertTableConnectionString("TableEndpoint=s3cr7;AccountKey=abc");
    expect(probe).toThrow(/KEYSTORE_TABLE_ENDPOINT is not a usable/);
    expect(probe).not.toThrow(/s3cr7/);
  });

  it.each([
    "https://foo.table.core.windows.net",
    "http://foo.table.core.windows.net",
  ])("rejects a URL instead of a connection string: %s", (value) => {
    expect(() => assertTableConnectionString(value)).toThrow(
      /connection string.*URL/i,
    );
  });

  it("rejects an endpoint without a credential", () => {
    expect(() =>
      assertTableConnectionString(
        "TableEndpoint=https://x.table.core.windows.net/",
      ),
    ).toThrow();
  });

  it("rejects a credential without an account or endpoint", () => {
    expect(() => assertTableConnectionString("AccountKey=abc")).toThrow();
  });

  it("rejects an empty string", () => {
    expect(() => assertTableConnectionString("")).toThrow();
  });

  it("never leaks an invalid connection string value", () => {
    const value = "https://x.table.core.windows.net/?sig=SUPERSECRETSIGVALUE";
    expect(() => assertTableConnectionString(value)).toThrow();
    try {
      assertTableConnectionString(value);
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain("SUPERSECRETSIGVALUE");
    }
  });

  it("never leaks a value through the Azure SDK's error message", () => {
    const value = "AccountName=x;AccountKey=SUPERSECRETKEYVALUE00000";
    expect(() => assertTableConnectionString(value)).toThrow();
    try {
      assertTableConnectionString(value);
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain(
        "SUPERSECRETKEYVALUE00000",
      );
    }
  });

  it("rejects a table backend URL before the Azure SDK can throw a TypeError", async () => {
    process.env.KEYSTORE_BACKEND = "table";
    process.env.KEYSTORE_TABLE_ENDPOINT = "https://foo.table.core.windows.net";

    await expect(getKeyStore()).rejects.toThrow(/connection string.*URL/i);
    await expect(getKeyStore()).rejects.not.toThrow(
      "Cannot read properties of undefined (reading 'toLowerCase')",
    );
  });
});
