import { corsHeaders, error } from "@/lib/http";
import { getSessionUser } from "@/lib/auth/session";
import { getDb } from "@/db/client";
import { getPlaygroundConfig } from "@/lib/playground";
import {
  playgroundAllowance,
  type PlaygroundAllowance,
} from "@/lib/playground-allowance";
import { resolvePlaygroundAccount } from "@/lib/playground-ledger";

export const runtime = "nodejs";

// Tells the playground whether its visitor is signed in, so it can say so
// before asking for the microphone (#129, #170). It only reads: it issues no
// token, spends no grant, records no attempt, and never returns the email. It
// also reports what is left of the free allowance (#197), read without the lock
// that serialises issuance.

function disabledOrForbidden(request: Request) {
  const config = getPlaygroundConfig();
  if (!config) return { failure: new Response(null, { status: 404 }) };
  const origin = request.headers.get("origin");
  if (origin && origin !== config.origin) {
    return {
      failure: error("origin_not_allowed", "Origin is not allowed", 403),
    };
  }
  return { config };
}

function readCorsHeaders(origin: string) {
  const headers = corsHeaders(origin);
  headers.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  return headers;
}

export async function OPTIONS(request: Request) {
  let access: ReturnType<typeof disabledOrForbidden>;
  try {
    access = disabledOrForbidden(request);
  } catch {
    return error(
      "configuration_error",
      "Invalid playground configuration",
      500,
    );
  }
  if ("failure" in access) return access.failure;
  if (request.headers.get("origin") !== access.config.origin) {
    return error("origin_not_allowed", "Origin is not allowed", 403);
  }
  return new Response(null, {
    status: 204,
    headers: readCorsHeaders(access.config.origin),
  });
}

export async function GET(request: Request) {
  let access: ReturnType<typeof disabledOrForbidden>;
  try {
    access = disabledOrForbidden(request);
  } catch {
    return error(
      "configuration_error",
      "Invalid playground configuration",
      500,
    );
  }
  if ("failure" in access) return access.failure;
  const headers = readCorsHeaders(access.config.origin);
  // The answer depends on the caller's cookie, so no cache may reuse it.
  headers.set("Cache-Control", "no-store");
  const user = await getSessionUser(request);
  if (!user) return Response.json({ signed_in: false }, { headers });
  const account = await resolvePlaygroundAccount(getDb(), user.id);
  return Response.json(
    {
      signed_in: true,
      name: user.name,
      provider: account?.provider ?? null,
      remaining_seconds: remainingFigure(await playgroundAllowance(account)),
    },
    { headers },
  );
}

// `null` is "no figure to show": unlimited, unlinked or unreadable, never zero.
function remainingFigure(allowance: PlaygroundAllowance): number | null {
  return allowance.status === "remaining" ? allowance.remainingSeconds : null;
}
