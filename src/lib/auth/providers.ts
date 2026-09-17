export type ProviderId = "github" | "google";

export const PROVIDERS: readonly { id: ProviderId; name: string }[] = [
  { id: "github", name: "GitHub" },
  { id: "google", name: "Google" },
];

// A provider is offered only when both halves of its OAuth client are set.
// Auth.js and the sign-in page read this one list, so the page can never show a
// button for a provider Auth.js does not know.
export function configuredProviders(
  env: NodeJS.ProcessEnv = process.env,
): ProviderId[] {
  return PROVIDERS.filter(({ id }) => {
    const prefix = `AUTH_${id.toUpperCase()}`;
    return Boolean(env[`${prefix}_ID`] && env[`${prefix}_SECRET`]);
  }).map(({ id }) => id);
}

// The same words the playground uses (#170), so both surfaces describe the
// account identically. The email is never part of it.
export function accountLabel(
  name: string | null,
  provider: string | null,
): string {
  const known = PROVIDERS.find(({ id }) => id === provider);
  const via = known ? ` with ${known.name}` : "";
  return name ? `Signed in${via} as ${name}.` : `Signed in${via}.`;
}
