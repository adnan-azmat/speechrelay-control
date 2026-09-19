import { error } from "@/lib/http";

const ORIGIN_FAILURE = () =>
  error("origin_not_allowed", "Origin is not allowed", 403);

function originOf(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function configuredControlOrigin(request: Request): string | null {
  // AUTH_URL is the deployment's public control origin. The request URL is a
  // safe local fallback for tests and hosts that provide the canonical URL
  // through the platform rather than an environment variable.
  return originOf(process.env.AUTH_URL) ?? originOf(request.url);
}

/**
 * Reject browser state changes from another origin before auth or database
 * work. Origin is required even when Sec-Fetch-Site says same-origin: older
 * and non-browser clients must not accidentally bypass this boundary.
 */
export function requestOriginFailure(
  request: Request,
  allowedOrigins: readonly string[] = [],
): Response | null {
  const originHeader = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  if (!originHeader || fetchSite === "cross-site" || fetchSite === "none") {
    return ORIGIN_FAILURE();
  }

  const origin = originOf(originHeader);
  const allowed = new Set(
    [configuredControlOrigin(request), ...allowedOrigins]
      .map((value) => originOf(value))
      .filter((value): value is string => value !== null),
  );
  if (!origin || !allowed.has(origin)) return ORIGIN_FAILURE();
  return null;
}
