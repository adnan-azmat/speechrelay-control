import { schemaLevel } from "@/lib/schema-level";

export const runtime = "nodejs";
// The answer describes this deployment right now, so it is never cached.
export const dynamic = "force-dynamic";

/**
 * Public health. It reports the one thing no other gate can see: whether the
 * database has the migrations this build expects (#199). It names the missing
 * migrations, because a boolean is not actionable, and it names nothing else —
 * no host, no connection string, no schema.
 */
export async function GET() {
  const schema = await schemaLevel();
  const healthy = schema.state !== "behind";
  return Response.json(
    { status: healthy ? "ok" : "degraded", schema },
    { status: healthy ? 200 : 503 },
  );
}
