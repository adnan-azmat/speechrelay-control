import { afterEach, describe, expect, it, vi } from "vitest";
import { HISTORY_DEADLINE_MS, requestDownload } from "@/app/dashboard/requests";

afterEach(() => vi.useRealTimers());

const href = "/api/sessions/s%201/download";
const json = (status: number, body: unknown) => Response.json(body, { status });

// #299: a failed download is a reason the page explains, never a navigation.
describe("download requests", () => {
  it.each([
    [401, "authentication-required"],
    [404, "gone"],
    [503, "unavailable"],
    [500, "unavailable"],
  ] as const)("reads %i as %s", async (status, reason) => {
    const fetchImpl = vi.fn(async () => json(status, { error: {} }));
    await expect(requestDownload(href, fetchImpl)).resolves.toEqual({
      kind: "failed",
      reason,
    });
  });

  it("keeps the transcript's file name and bytes", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response("Speaker 1: hello\n", {
          headers: {
            "content-disposition": 'attachment; filename="s 1.txt"',
          },
        }),
    );
    const outcome = await requestDownload(href, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledWith(href, expect.anything());
    expect(outcome).toMatchObject({ kind: "file", filename: "s 1.txt" });
    if (outcome.kind !== "file") throw new Error("expected a file");
    await expect(outcome.blob.text()).resolves.toBe("Speaker 1: hello\n");
  });

  it("asks for audio's signed link instead of following the redirect", async () => {
    const signed = "https://account.blob.core.windows.net/content/a.wav?sig=x";
    const fetchImpl = vi.fn(async () => json(200, { url: signed }));
    await expect(
      requestDownload(`${href}?format=audio`, fetchImpl),
    ).resolves.toEqual({ kind: "link", url: signed });
    expect(fetchImpl).toHaveBeenCalledWith(
      `${href}?format=audio&link=1`,
      expect.anything(),
    );
    // Anything but an https link is not followed.
    fetchImpl.mockResolvedValueOnce(json(200, { url: "javascript:alert(1)" }));
    await expect(
      requestDownload(`${href}?format=audio`, fetchImpl),
    ).resolves.toEqual({ kind: "failed", reason: "unavailable" });
  });

  it("ends a stalled or lost request as unavailable", async () => {
    vi.useFakeTimers();
    const stalled = requestDownload(href, () => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(HISTORY_DEADLINE_MS);
    await expect(stalled).resolves.toEqual({
      kind: "failed",
      reason: "unavailable",
    });
    await expect(
      requestDownload(href, async () => {
        throw new TypeError("network");
      }),
    ).resolves.toEqual({ kind: "failed", reason: "unavailable" });
  });
});
