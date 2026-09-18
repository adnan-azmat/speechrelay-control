"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ApiAccessNotice } from "./api-access-notice";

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
  const [pendingRevoke, setPendingRevoke] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => setToken(null), []);

  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const response = await fetch(`/api/projects/${projectId}/keys`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label }),
    });
    const body: unknown = await response.json();
    if (!response.ok) {
      setError(
        (body as { error?: { message?: string } }).error?.message ??
          "Unable to issue key",
      );
      return;
    }
    setToken((body as { token: string }).token);
    setLabel("");
    router.refresh();
  }

  async function revoke(keyId: string) {
    setError(null);
    const response = await fetch(`/api/keys/${keyId}/revoke`, {
      method: "POST",
    });
    const body: unknown = await response.json();
    if (!response.ok) {
      setError(
        (body as { error?: { message?: string } }).error?.message ??
          "Unable to revoke key",
      );
      return;
    }
    setPendingRevoke(null);
    router.refresh();
  }

  return (
    <section>
      {apiAccess ? (
        <>
          <h3>Issue key</h3>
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
            <button type="submit">Issue key</button>
          </form>
        </>
      ) : (
        <ApiAccessNotice />
      )}
      {error ? <p role="alert">{error}</p> : null}
      {token ? (
        <section>
          <p>This token will not be shown again. Copy it now.</p>
          <code>{token}</code>
          <button type="button" onClick={() => setToken(null)}>
            Dismiss
          </button>
        </section>
      ) : null}
      <h3>Active keys</h3>
      {keys
        .filter((key) => !key.revoked_at)
        .map((key) =>
          pendingRevoke === key.key_id ? (
            <button
              key={key.key_id}
              type="button"
              onClick={() => revoke(key.key_id)}
            >
              Confirm revoke
            </button>
          ) : (
            <button
              key={key.key_id}
              type="button"
              onClick={() => setPendingRevoke(key.key_id)}
            >
              Revoke {key.label}
            </button>
          ),
        )}
    </section>
  );
}
