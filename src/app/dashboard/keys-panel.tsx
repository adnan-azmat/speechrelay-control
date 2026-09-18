"use client";

import {
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import { ApiAccessNotice } from "./api-access-notice";
import { singleFlight } from "./requests";

type Key = {
  key_id: string;
  label: string;
  revoked_at: Date | null;
};

export function KeysPanel({
  projectId,
  keys,
  apiAccess,
}: {
  projectId: string;
  keys: Key[];
  apiAccess: boolean;
}) {
  const router = useRouter();
  const [label, setLabel] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [confirmingRevoke, setConfirmingRevoke] = useState<string | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<string | null>(null);
  const [issuePending, setIssuePending] = useState(false);
  const [notice, setNotice] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const run = useRef(singleFlight()).current;
  const tokenRef = useRef<HTMLElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const issueRef = useRef<HTMLButtonElement>(null);
  const restoreFocusKey = useRef<string | null>(null);
  const revokeRefs = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    if (token) tokenRef.current?.focus();
  }, [token]);

  useEffect(() => {
    if (confirmingRevoke) {
      confirmRef.current?.focus();
      return;
    }
    const keyId = restoreFocusKey.current;
    restoreFocusKey.current = null;
    if (keyId) revokeRefs.current.get(keyId)?.focus();
  }, [confirmingRevoke]);

  function responseMessage(body: unknown, fallback: string) {
    if (typeof body !== "object" || body === null) return fallback;
    const message = (body as { error?: { message?: unknown } }).error?.message;
    return typeof message === "string" ? message : fallback;
  }

  async function readBody(response: Response) {
    try {
      return (await response.json()) as unknown;
    } catch {
      return null;
    }
  }

  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run("issue", async () => {
      setIssuePending(true);
      setError(null);
      setCopyStatus("");
      setNotice("Issuing API key…");
      try {
        const response = await fetch(`/api/projects/${projectId}/keys`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ label }),
        });
        const body = await readBody(response);
        if (!response.ok) {
          setNotice("");
          setError(responseMessage(body, "Unable to issue key"));
          return;
        }
        const issued = (body as { token?: unknown }).token;
        if (typeof issued !== "string") {
          setNotice("");
          setError("Unable to issue key");
          return;
        }
        setToken(issued);
        setLabel("");
        setNotice("API key issued. Your one-time token is ready to copy.");
        router.refresh();
      } catch {
        setNotice("");
        setError("Unable to issue key. Nothing was changed; try again.");
      } finally {
        setIssuePending(false);
      }
    });
  }

  async function revoke(keyId: string) {
    const key = keys.find((item) => item.key_id === keyId);
    if (!key) return;
    await run(`revoke:${keyId}`, async () => {
      setPendingRevoke(keyId);
      setError(null);
      setNotice(`Revoking ${key.label}…`);
      try {
        const response = await fetch(`/api/keys/${keyId}/revoke`, {
          method: "POST",
        });
        const body = await readBody(response);
        if (!response.ok) {
          setNotice("");
          setError(
            `${responseMessage(body, "Unable to revoke key")} The key is still active; try again.`,
          );
          return;
        }
        setConfirmingRevoke(null);
        setNotice(`${key.label} revoked.`);
        router.refresh();
      } catch {
        setNotice("");
        setError(
          `Unable to revoke ${key.label}. The key is still active; try again.`,
        );
      } finally {
        setPendingRevoke(null);
      }
    });
  }

  function beginRevoke(keyId: string, label: string) {
    setError(null);
    setConfirmingRevoke(keyId);
    setNotice(`Confirm revoking ${label}. This cannot be undone.`);
  }

  function cancelRevoke(keyId: string) {
    restoreFocusKey.current = keyId;
    setConfirmingRevoke(null);
    setNotice("Revoke cancelled.");
  }

  function handleConfirmationKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Escape" || !confirmingRevoke) return;
    event.preventDefault();
    cancelRevoke(confirmingRevoke);
  }

  async function copyToken() {
    if (!token) return;
    try {
      if (!navigator.clipboard) throw new Error("clipboard_unavailable");
      await navigator.clipboard.writeText(token);
      setCopyStatus("Token copied.");
    } catch {
      setCopyStatus("Copy is unavailable. Select the token above.");
    }
  }

  function dismissToken() {
    setToken(null);
    setCopyStatus("");
    setNotice("One-time API token dismissed.");
    issueRef.current?.focus();
  }

  return (
    <section>
      {apiAccess ? (
        <>
          <h3 id="issue-key-heading">Issue key</h3>
          <form onSubmit={issue}>
            <label>
              Label{" "}
              <input
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                required
                maxLength={64}
              />
            </label>
            <button
              ref={issueRef}
              type="submit"
              disabled={issuePending}
              aria-busy={issuePending}
            >
              {issuePending ? "Issuing key…" : "Issue key"}
            </button>
          </form>
        </>
      ) : (
        <ApiAccessNotice />
      )}
      <p role="status" aria-live="polite" aria-atomic="true">
        {notice}
      </p>
      {error ? <p role="alert">{error}</p> : null}
      {token ? (
        <section aria-labelledby="one-time-token-heading">
          <h4 id="one-time-token-heading">One-time API token</h4>
          <p>This token will not be shown again. Copy it now.</p>
          <code ref={tokenRef} tabIndex={-1} aria-label="One-time API token">
            {token}
          </code>
          <button type="button" onClick={() => void copyToken()}>
            Copy token
          </button>{" "}
          <button type="button" onClick={dismissToken}>
            Dismiss
          </button>
          <p role="status" aria-live="polite">
            {copyStatus}
          </p>
        </section>
      ) : null}
      <h3>Active keys</h3>
      {keys
        .filter((key) => !key.revoked_at)
        .map((key) => {
          const confirming = confirmingRevoke === key.key_id;
          const revoking = pendingRevoke === key.key_id;
          if (confirming) {
            return (
              <div
                key={key.key_id}
                role="group"
                aria-labelledby="revoke-confirmation-copy"
                onKeyDown={handleConfirmationKeyDown}
              >
                <p id="revoke-confirmation-copy">
                  Revoke {key.label}? This cannot be undone.
                </p>
                <button
                  ref={confirmRef}
                  type="button"
                  disabled={revoking}
                  aria-busy={revoking}
                  onClick={() => void revoke(key.key_id)}
                >
                  {revoking
                    ? `Revoking ${key.label}…`
                    : `Confirm revoke ${key.label}`}
                </button>{" "}
                <button
                  type="button"
                  disabled={revoking}
                  onClick={() => cancelRevoke(key.key_id)}
                >
                  Cancel
                </button>
              </div>
            );
          }
          return (
            <button
              key={key.key_id}
              ref={(button) => {
                if (button) revokeRefs.current.set(key.key_id, button);
                else revokeRefs.current.delete(key.key_id);
              }}
              type="button"
              onClick={() => beginRevoke(key.key_id, key.label)}
            >
              Revoke {key.label}
            </button>
          );
        })}
    </section>
  );
}
