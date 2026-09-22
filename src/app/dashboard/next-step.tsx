import { siteHref } from "@/design/sites";
import { API_WAITLIST_URL } from "@/lib/api-access";
import styles from "./dashboard.module.css";

/**
 * The overview's next step, which follows product state (#189): the playground
 * is open to every account, the API is not open yet, and the Quickstart is
 * offered only where a key can actually be used. The playground origin comes
 * from the deployment; without it, no link into an origin that may not exist.
 */
export function NextStep({
  playgroundOrigin,
  apiAccess,
}: {
  playgroundOrigin: string | null;
  apiAccess: boolean;
}) {
  return (
    <p className={styles.nextStep}>
      Next:{" "}
      {playgroundOrigin ? (
        <>
          <a href={playgroundOrigin}>Open the playground</a> for a free
          session.{" "}
        </>
      ) : null}
      {apiAccess ? (
        <>
          API access is open; the{" "}
          <a href={`${siteHref("docs")}/quickstart`}>Quickstart</a> takes you
          from a key to a first transcript.
        </>
      ) : (
        <>
          API access is not open yet.{" "}
          <a href={API_WAITLIST_URL}>Join the API waitlist</a> to hear when it
          opens.
        </>
      )}
    </p>
  );
}
