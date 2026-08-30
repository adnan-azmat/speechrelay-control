import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/playground/status/route";
import { getFleetStatus, resetFleetStatusForTests } from "@/lib/fleet/status";

beforeEach(() => {
  resetFleetStatusForTests();
});

afterEach(() => {
  delete process.env.WORKER_HEALTH_URL;
  delete process.env.PLAYGROUND_ORIGIN;
  vi.unstubAllGlobals();
});

describe("fleet status", () => {
  it("answers unknown without probing when the worker health URL is unset", async () => {
    const fetchImpl = vi.fn();
    const status = await getFleetStatus({ fetch: fetchImpl });
    expect(status.fleet).toBe("unknown");
    expect(fetchImpl).toHaveBeenCalledTimes(0);
  });

  it("reports up for a successful probe", async () => {
    process.env.WORKER_HEALTH_URL = "https://worker.example/ready";
    const status = await getFleetStatus({
      fetch: vi.fn().mockResolvedValue(new Response(null, { status: 200 })),
    });
    expect(status.fleet).toBe("up");
  });

  it("reports down for an unsuccessful probe", async () => {
    process.env.WORKER_HEALTH_URL = "https://worker.example/ready";
    const status = await getFleetStatus({
      fetch: vi.fn().mockResolvedValue(new Response(null, { status: 503 })),
    });
    expect(status.fleet).toBe("down");
  });

  it("reports down when a probe throws", async () => {
    process.env.WORKER_HEALTH_URL = "https://worker.example/ready";
    const status = await getFleetStatus({
      fetch: vi.fn().mockRejectedValue(new Error("timeout")),
    });
    expect(status.fleet).toBe("down");
  });

  it("caches a probe result", async () => {
    process.env.WORKER_HEALTH_URL = "https://worker.example/ready";
    let now = 1_000;
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 200 }));
    const first = await getFleetStatus({ fetch: fetchImpl, now: () => now });
    now += 1_000;
    const second = await getFleetStatus({ fetch: fetchImpl, now: () => now });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(second.checkedAt).toEqual(first.checkedAt);
  });

  it("probes again after the cache expires", async () => {
    process.env.WORKER_HEALTH_URL = "https://worker.example/ready";
    let now = 1_000;
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 200 }));
    await getFleetStatus({ fetch: fetchImpl, now: () => now });
    now += 16_000;
    await getFleetStatus({ fetch: fetchImpl, now: () => now });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("shares an in-flight probe", async () => {
    process.env.WORKER_HEALTH_URL = "https://worker.example/ready";
    let resolveFetch: (response: Response) => void;
    const deferred = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    const fetchImpl = vi.fn().mockReturnValue(deferred);
    const first = getFleetStatus({ fetch: fetchImpl });
    const second = getFleetStatus({ fetch: fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    resolveFetch!(new Response(null, { status: 200 }));
    await expect(first).resolves.toEqual(await second);
  });

  it("does not send credentials with the health probe", async () => {
    process.env.WORKER_HEALTH_URL = "https://worker.example/ready?secret=no";
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 200 }));
    await getFleetStatus({ fetch: fetchImpl });
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect(init.headers).toBeUndefined();
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    expect(new Headers(init.headers).has("cookie")).toBe(false);
  });

  it("gates the status route and returns an injected-up fleet answer", async () => {
    let response = await GET(
      new Request("https://control.example/api/playground/status"),
    );
    expect(response!.status).toBe(404);

    resetFleetStatusForTests();
    process.env.PLAYGROUND_ORIGIN = "https://play.speechrelay.online";
    process.env.WORKER_HEALTH_URL = "https://worker.example/ready";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 200 })),
    );
    response = await GET(
      new Request("https://control.example/api/playground/status"),
    );
    expect(response!.status).toBe(200);
    expect(await response!.json()).toEqual(
      expect.objectContaining({ fleet: "up" }),
    );
  });
});
