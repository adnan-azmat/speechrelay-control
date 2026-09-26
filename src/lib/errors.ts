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

/**
 * A fixed name for a failure, for a log line whose error may carry a record.
 *
 * #221: the Azure Table SDK can echo the entity it was sent inside its error
 * message, so a key-store failure put the record's salt, digest, project and
 * label into the log through describeError, whose patterns only remove
 * credential shapes. Adding patterns cannot keep up with every payload, so
 * where a failing call handled a key record this is logged instead. It reads
 * only typed status and code fields, never a message, name, request, response
 * or entity, and it answers with one of the constants below.
 */
export type FailureClass =
  | "rejected"
  | "unauthorized"
  | "not_found"
  | "conflict"
  | "throttled"
  | "service_unavailable"
  | "network"
  | "database_connection"
  | "database_conflict"
  | "database_constraint"
  | "database_unavailable"
  | "database_error"
  | "unknown";

const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "REQUEST_SEND_ERROR",
]);

function httpClass(status: number): FailureClass {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 404) return "not_found";
  if (status === 409 || status === 412) return "conflict";
  if (status === 429) return "throttled";
  if (status >= 500) return "service_unavailable";
  return "rejected";
}

// SQLSTATE classes: 08 connection, 23 integrity, 40 rollback (serialization or
// deadlock), 53/57/58 resources, operator intervention and system errors.
function sqlClass(code: string): FailureClass {
  const group = code.slice(0, 2);
  if (group === "08") return "database_connection";
  if (group === "23") return "database_constraint";
  if (group === "40") return "database_conflict";
  if (group === "53" || group === "57" || group === "58")
    return "database_unavailable";
  return "database_error";
}

export type ClassifiedFailure = { class: FailureClass; status?: number };

/**
 * What a key-store backend throws instead of its own error (#217). An Azure
 * Table error keeps the request and the response body, which can echo the
 * entity, and a JSON parse error quotes the file it read; either can hold a
 * record's salt, digest, project and label. Anything that logs or rethrows this
 * one — including Next's handler for an uncaught error — sees only the
 * operation, the class and the status. The original error is not kept, not
 * even as `cause`.
 */
export class KeyStoreError extends Error {
  constructor(
    readonly operation: "put" | "create" | "revoke" | "list",
    readonly failure: ClassifiedFailure,
  ) {
    super(
      `key store ${operation} failed: ${failure.class}${failure.status ? ` ${failure.status}` : ""}`,
    );
    this.name = "KeyStoreError";
  }
}

export function classifyFailure(error: unknown): ClassifiedFailure {
  // Drizzle wraps the driver's error in `cause`, so follow a short chain.
  let current = error;
  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof current !== "object" || current === null) break;
    let statusCode: unknown, code: unknown, cause: unknown;
    try {
      if (current instanceof KeyStoreError) return current.failure;
      ({ statusCode, code, cause } = current as Record<string, unknown>);
    } catch {
      // A throwing getter must not turn the log line into a second failure.
      break;
    }
    if (
      typeof statusCode === "number" &&
      Number.isInteger(statusCode) &&
      statusCode >= 400 &&
      statusCode <= 599
    ) {
      return { class: httpClass(statusCode), status: statusCode };
    }
    if (typeof code === "string") {
      if (NETWORK_CODES.has(code)) return { class: "network" };
      if (/^[0-9A-Z]{5}$/.test(code)) return { class: sqlClass(code) };
    }
    current = cause;
  }
  return { class: "unknown" };
}
