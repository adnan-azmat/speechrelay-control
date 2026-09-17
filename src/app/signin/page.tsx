import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { configuredProviders } from "@/lib/auth/providers";
import { pageTitle } from "@/lib/page-title";
import { continueWithProvider } from "./actions";
import { SignInView, signInCallback, signInMessage } from "./sign-in-view";

export const metadata: Metadata = { title: pageTitle("Sign in") };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  if (await getSessionUserFromCookies()) redirect("/dashboard");
  return (
    <SignInView
      providers={configuredProviders()}
      callbackUrl={signInCallback(params.callbackUrl)}
      message={signInMessage(params.error, params.signedOut)}
      action={continueWithProvider}
    />
  );
}
