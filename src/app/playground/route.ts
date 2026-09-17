import { getSessionUser } from "@/lib/auth/session";

export const runtime = "nodejs";

// The playground's sign-in link (#130). It takes no parameters, so it can only
// ever send the browser to the configured playground origin or to this app's
// own sign-in page. A signed-out visitor signs in and Auth.js brings them back
// here (a same-origin callback), and this route then sends them on.
export async function GET(request: Request) {
  const playgroundOrigin = process.env.PLAYGROUND_ORIGIN;
  if (!playgroundOrigin) return new Response(null, { status: 404 });
  if (await getSessionUser(request))
    return Response.redirect(playgroundOrigin, 303);
  const signIn = new URL("/api/auth/signin", request.url);
  signIn.searchParams.set("callbackUrl", "/playground");
  return Response.redirect(signIn, 303);
}
