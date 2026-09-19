import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import {
  ACCOUNT_DELETION_CONFIRMATION,
  requestAccountDeletion,
} from "@/lib/account-deletion";
import { error } from "@/lib/http";
import { requestOriginFailure } from "@/lib/request-origin";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const originFailure = requestOriginFailure(request);
  if (originFailure) return originFailure;
  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Sign in required", 401);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return error("bad_request", "Invalid JSON", 400);
  }
  if (
    !body ||
    typeof body !== "object" ||
    (body as { confirmation?: unknown }).confirmation !==
      ACCOUNT_DELETION_CONFIRMATION
  ) {
    return error("bad_request", "Type DELETE to confirm account deletion", 400);
  }

  try {
    const result = await requestAccountDeletion(user.id);
    if (result.status === "blocked") {
      return error(
        "organization_members",
        "You own an organization with other members; account deletion would strand their content.",
        409,
      );
    }
    if (result.status === "pending") {
      return Response.json(
        {
          status: "pending",
          message:
            "Deletion is queued until the stored content can be removed. You can retry from settings.",
        },
        { status: 202 },
      );
    }

    const response = NextResponse.json({
      status: "deleted",
      redirect_to: result.redirectTo,
    });
    clearSessionCookies(response);
    return response;
  } catch (cause) {
    console.error(
      `account_delete.failed error=${cause instanceof Error ? cause.name : "unknown"}`,
    );
    return error("internal", "Account deletion could not be completed", 500);
  }
}

function clearSessionCookies(response: NextResponse) {
  for (const name of [
    "authjs.session-token",
    "__Secure-authjs.session-token",
  ]) {
    response.cookies.set({
      name,
      value: "",
      maxAge: 0,
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: name.startsWith("__Secure-"),
    });
  }
}
