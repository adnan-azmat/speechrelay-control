export function error(
  code: string,
  message: string,
  status: number,
  headers?: HeadersInit,
) {
  return Response.json({ error: { code, message } }, { status, headers });
}

/* The cross-origin response headers a browser route answers with. The caller
   decides which origins are allowed; this only names the mechanics, and it
   echoes the one origin it was given rather than a wildcard, so a page on an
   unknown origin is never handed a readable response (see the waitlist route
   and the playground routes). */
export function corsHeaders(origin: string): Headers {
  return new Headers({
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    Vary: "Origin",
  });
}

/* A request body that must be a JSON object. `null`, an array or a bare value
   parses as valid JSON, so a cast alone lets a route read a field of `null`
   and answer 500 instead of its 400 (#294). Answers null for every body that
   is not an object. */
export async function readJsonObject(
  request: Request,
): Promise<Record<string, unknown> | null> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  return body !== null && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null;
}
