import { PROVIDERS, type ProviderId } from "@/lib/auth/providers";
import chrome from "@/design/site-chrome.module.css";
import { ProviderIcon } from "./provider-icons";
import styles from "./signin.module.css";

export type SignInMessage = { tone: "error" | "notice"; text: string };

// Auth.js puts its error type in ?error=. Only known types get specific words;
// the raw value is never shown, because anyone can put text in a URL.
export function signInMessage(
  error: unknown,
  deleted: unknown = undefined,
): SignInMessage | null {
  // There is no signed-out notice here any more: signing out lands on the
  // marketing site (owner, 2026-09-18), so nothing reaches this page to say it.
  if (typeof error !== "string" || !error) {
    return deleted === "1"
      ? { tone: "notice", text: "Your account was deleted." }
      : null;
  }
  if (error === "OAuthCallbackError" || error === "AccessDenied")
    return {
      tone: "error",
      text: "Sign-in was cancelled or not allowed, so no account was created. You can try again.",
    };
  if (error === "OAuthAccountNotLinked")
    return {
      tone: "error",
      text: "This email already belongs to an account that signs in another way. Continue with the provider you used the first time.",
    };
  return {
    tone: "error",
    text: "Sign-in did not complete. Please try again; if it keeps failing, the problem is on our side.",
  };
}

// Sign-in always names where to go next: Auth.js otherwise falls back to a
// callback cookie an earlier playground sign-in may have left (docs/TRAPS.md).
export function signInCallback(value: unknown): string {
  return typeof value === "string" && value ? value : "/dashboard";
}

export function SignInView({
  providers,
  callbackUrl,
  message,
  action,
}: {
  providers: readonly ProviderId[];
  callbackUrl: string;
  message: SignInMessage | null;
  action: (formData: FormData) => Promise<void>;
}) {
  const missing = PROVIDERS.filter(({ id }) => !providers.includes(id));
  return (
    <div className={styles.page}>
      <section className={styles.panel} aria-labelledby="signin-title">
        <h1 id="signin-title" className={styles.title}>
          Sign in to SpeechRelay
        </h1>
        <p className={styles.lead}>
          One account for the free playground and for your dashboard, where you
          find your recordings and settings.
        </p>
        {message ? (
          <p
            className={message.tone === "error" ? styles.error : styles.notice}
            role={message.tone === "error" ? "alert" : "status"}
          >
            {message.text}
          </p>
        ) : null}
        {providers.length > 0 ? (
          <form action={action} className={styles.providers}>
            <input type="hidden" name="callbackUrl" value={callbackUrl} />
            {PROVIDERS.filter(({ id }) => providers.includes(id)).map(
              ({ id, name }) => (
                <button
                  key={id}
                  type="submit"
                  name="provider"
                  value={id}
                  className={styles.provider}
                >
                  <ProviderIcon provider={id} />
                  Continue with {name}
                </button>
              ),
            )}
          </form>
        ) : (
          <p className={styles.error} role="alert">
            Sign-in is unavailable right now because no sign-in provider is set
            up. Please try again later.
          </p>
        )}
        {providers.length > 0 && missing.length > 0 ? (
          <p className={styles.small}>
            Sign-in with {missing.map(({ name }) => name).join(" or ")} is not
            available right now.
          </p>
        ) : null}
        <p className={styles.small}>
          Signing in for the first time creates a free account with an
          organization and a project. By continuing you agree to the{" "}
          <a href="https://speechrelay.online/terms">Terms</a> and{" "}
          <a href="https://speechrelay.online/privacy">Privacy Policy</a>.
        </p>
      </section>
      <p className={styles.aside}>
        New to SpeechRelay?{" "}
        <a className={chrome.buttonSecondary} href="https://speechrelay.online">
          See what it does
        </a>
      </p>
    </div>
  );
}
