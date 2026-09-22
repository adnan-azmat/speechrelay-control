/**
 * What went wrong, in a form that is safe to write to a log.
 *
 * #198: the playground began returning 500 from token issuance, and the
 * deployment's log line carried an empty message, because the handler caught
 * the error and discarded it. A failure nobody can name is a failure nobody can
 * fix, so the catch now records this.
 *
 * Credentials reach error messages easily — an Azure connection string is one
 * `AccountKey=` away from an SDK message, and this project's rule is that a
 * secret is never printed, only pointed at. So known credential shapes are
 * removed before anything is written, rather than trusting each SDK to be
 * careful on our behalf.
 */
const CREDENTIAL_PATTERNS = [
  /AccountKey=[^;\s]+/gi,
  /SharedAccessSignature=[^;\s]+/gi,
  /\bsig=[^&;\s]+/gi,
  /\bse=[^&;\s]+/gi,
  // A bearer token or a connection string pasted whole into a message.
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  // Our own customer token shape, which must never be stored or logged.
  /\bsrk_[a-z2-7]{16}_[a-z2-7]{32}\b/g,
];

export function redact(text: string): string {
  return CREDENTIAL_PATTERNS.reduce(
    (safe, pattern) => safe.replace(pattern, "[redacted]"),
    text,
  );
}

/**
 * Drizzle appends the bound values to a failed query's message —
 * `Failed query: insert …\nparams: Personal,alice.example` — and those values
 * can carry an email, a slug or an internal id. They are dropped before the
 * message is logged, because a log line is not a place for a person's data.
 */
function withoutBoundValues(message: string): string {
  return message.replace(/\nparams:[\s\S]*$/i, "");
}

export function describeError(error: unknown): {
  name: string;
  message: string;
} {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: redact(withoutBoundValues(error.message)),
    };
  }
  return {
    name: typeof error,
    message: redact(withoutBoundValues(String(error))),
  };
}
