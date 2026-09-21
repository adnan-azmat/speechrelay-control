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
