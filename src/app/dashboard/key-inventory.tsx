// Next.js App Router page modules may export only well-known members (default,
// metadata, ...), so the inventory cannot live in page.tsx: exporting it there
// fails `next build` type checking with TS2344. It is its own module so both the
// page's panel and the test can import it.
import type { ReactNode } from "react";
import { LocalTime } from "./local-time";
import styles from "./dashboard.module.css";

export type DashboardKey = {
  key_id: string;
  project_id: string;
  label: string;
  created_at: Date;
  revoked_at: Date | null;
  last_used_at: Date | null;
};

/**
 * One inventory for active and revoked keys. Each row keeps its action beside
 * its own metadata, so a revoke never sits in a separate list (#173). The
 * action is a render prop because the panel owns the confirmation, pending and
 * focus state, and a server component cannot pass a handler down.
 */
export function KeyInventory({
  keys,
  renderAction,
}: {
  keys: DashboardKey[];
  renderAction?: (key: DashboardKey) => ReactNode;
}) {
  return (
    <ul className={styles.keyInventory}>
      {keys.map((key) => {
        const action = renderAction?.(key);
        return (
          <li key={key.key_id} className={styles.keyRow}>
            <div className={styles.keyIdentity}>
              <h3>{key.label}</h3>
              <code className={styles.keyId}>
                <span className={styles.srOnly}>Key ID </span>
                {key.key_id}
              </code>
            </div>
            <dl className={styles.keyFacts}>
              <div>
                <dt>Created</dt>
                <dd>
                  <LocalTime value={key.created_at.toISOString()} />
                </dd>
              </div>
              <div>
                <dt>Last used</dt>
                <dd>
                  {key.last_used_at ? (
                    <LocalTime value={key.last_used_at.toISOString()} />
                  ) : (
                    "Never"
                  )}
                </dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>
                  {key.revoked_at ? (
                    <>
                      Revoked <LocalTime value={key.revoked_at.toISOString()} />
                    </>
                  ) : (
                    "Active"
                  )}
                </dd>
              </div>
            </dl>
            {action ? <div className={styles.keyAction}>{action}</div> : null}
          </li>
        );
      })}
    </ul>
  );
}
