"use client";

import { useRef, useState } from "react";
import {
  deleteAccount,
  singleFlight,
  type AccountDeletionResponse,
} from "../requests";

const CONFIRMATION = "DELETE";

export function AccountDeletionPanel() {
  const [confirming, setConfirming] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const run = useRef(singleFlight()).current;

  async function submit() {
    setFailure("");
    setNotice("");
    setPending(true);
    const result = await run("account-deletion", () =>
      deleteAccount(confirmation),
    );
    if (result === undefined) return;
    setPending(false);
    handleResult(result);
  }

  function handleResult(result: AccountDeletionResponse) {
    if (!result) {
      setFailure(
        "Account deletion could not be completed. Nothing was changed.",
      );
      return;
    }
    if (result.status === "deleted") {
      window.location.assign(result.redirect_to);
      return;
    }
    if (result.status === "blocked") {
      setFailure(result.message);
      setConfirming(false);
      return;
    }
    setNotice(result.message);
  }

  return (
    <section aria-labelledby="delete-account-heading">
      <h2 id="delete-account-heading">Delete account</h2>
      <p>
        This permanently removes the account and its sign-in link. It cannot be
        undone.
      </p>
      <ul>
        <li>
          Deleted: sessions, transcripts, audio and keys issued to this account.
        </li>
        <li>
          Deleted: organizations you alone own, including their project content.
        </li>
        <li>
          Kept: the pseudonymous usage record that protects the free allowance
          from being reset by creating another account.
        </li>
        <li>
          Kept: API project content in an organization that remains shared with
          other members.
        </li>
      </ul>
      <p>
        If you own an organization with other members, deletion is refused so
        their content is not stranded.
      </p>
      <p>Choose Delete account, then Type DELETE to confirm.</p>
      <p role="status" aria-live="polite">
        {notice}
      </p>
      {failure ? <p role="alert">{failure}</p> : null}
      {confirming ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label htmlFor="delete-account-confirmation">
            Type DELETE to confirm
          </label>{" "}
          <input
            id="delete-account-confirmation"
            name="confirmation"
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />{" "}
          <button
            type="submit"
            disabled={pending || confirmation !== CONFIRMATION}
          >
            {pending ? "Deleting…" : "Delete account"}
          </button>{" "}
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              setConfirming(false);
              setConfirmation("");
            }}
          >
            Cancel
          </button>
        </form>
      ) : (
        <button type="button" onClick={() => setConfirming(true)}>
          Delete account
        </button>
      )}
    </section>
  );
}
