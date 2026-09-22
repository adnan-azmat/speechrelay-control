import styles from "./dashboard.module.css";

// The dashboard's shape while the organization, project and key queries
// resolve (#167). The regions, headings and row heights match the page that
// replaces it, so navigation acknowledges itself and the real content arrives
// without moving anything. Nothing here animates.
export default function Loading() {
  return (
    <>
      <p className={styles.srOnly} role="status">
        Loading the dashboard
      </p>
      <div className={styles.intro}>
        <h1>Dashboard</h1>
        <p className={styles.nextStep}>Checking your account and keys.</p>
      </div>
      <div className={styles.scopes} aria-hidden="true">
        <div className={styles.scope}>
          <span className={styles.scopeLabel}>Organization</span>
          <span className={styles.placeholderChip} />
        </div>
        <div className={styles.scope}>
          <span className={styles.scopeLabel}>Project</span>
          <span className={styles.placeholderChip} />
        </div>
      </div>
      <section aria-labelledby="keys-loading" className={styles.region}>
        <h2 id="keys-loading">API keys</h2>
        <p className={styles.regionLead}>Loading this project&apos;s keys.</p>
        <div className={styles.placeholderTable} aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      </section>
    </>
  );
}
