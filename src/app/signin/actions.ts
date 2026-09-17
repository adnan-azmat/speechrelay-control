"use server";

import { AuthError } from "next-auth";
import { redirect } from "next/navigation";
import { configuredProviders } from "@/lib/auth/providers";
import { signInCallback } from "./sign-in-view";

export async function continueWithProvider(formData: FormData) {
  const callbackUrl = signInCallback(formData.get("callbackUrl"));
  const provider = formData.get("provider");
  const back = (error: string) =>
    `/signin?${new URLSearchParams({ callbackUrl, error })}`;
  if (
    typeof provider !== "string" ||
    !configuredProviders().some((id) => id === provider)
  )
    redirect(back("Configuration"));
  // Loaded on submit: building the Auth.js config opens the database client,
  // which rendering this page does not need.
  const { signIn } = await import("@/lib/auth/auth");
  try {
    // Auth.js checks redirectTo against callbacks.redirect (allowedRedirect)
    // before it is used, so a callbackUrl typed into the URL cannot leave the
    // app or the playground.
    await signIn(provider, { redirectTo: callbackUrl });
  } catch (error) {
    // signIn ends in redirect(), which throws; only Auth.js failures stop here.
    if (error instanceof AuthError) redirect(back(error.type));
    throw error;
  }
}
