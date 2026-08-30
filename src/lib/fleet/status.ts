/**
 * Probes the worker health endpoint. A "down" answer means the probe did not
 * get a 2xx within 2 s; it does not prove the VM is deallocated, because a
 * network fault is indistinguishable here.
 */
export type FleetState = "up" | "down" | "unknown";
export type FleetStatus = { fleet: FleetState; checkedAt: Date };

type Fetch = typeof fetch;
type Options = { fetch?: Fetch; now?: () => number };
type CachedStatus = { status: FleetStatus; expiresAt: number };

const CACHE_MS = 15_000;
let cached: CachedStatus | undefined;
let inFlight: Promise<FleetStatus> | undefined;

export async function getFleetStatus(
  options: Options = {},
): Promise<FleetStatus> {
  const now = options.now ?? Date.now;
  const checkedAt = new Date(now());
  const url = process.env.WORKER_HEALTH_URL;
  if (!url) return { fleet: "unknown", checkedAt };

  if (cached && cached.expiresAt > checkedAt.getTime()) return cached.status;
  // This unauthenticated route needs caching and single-flight so a request
  // flood cannot become an outbound request flood against the worker.
  if (inFlight) return inFlight;

  const fetchImpl = options.fetch ?? fetch;
  inFlight = (async () => {
    let fleet: FleetState = "down";
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        cache: "no-store",
        signal: AbortSignal.timeout(2_000),
        redirect: "manual",
      });
      if (response.ok) fleet = "up";
    } catch {
      fleet = "down";
    }
    const status = { fleet, checkedAt };
    cached = { status, expiresAt: checkedAt.getTime() + CACHE_MS };
    return status;
  })();
  try {
    return await inFlight;
  } finally {
    inFlight = undefined;
  }
}

export function resetFleetStatusForTests() {
  cached = undefined;
  inFlight = undefined;
}
