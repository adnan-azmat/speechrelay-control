import { accountLabel } from "@/lib/auth/providers";
import { signOutToSignIn } from "../signout/actions";
import styles from "./dashboard.module.css";

export function AccountBar({
  name,
  provider,
}: {
  name: string | null;
  provider: string | null;
}) {
  return (
    <div className={styles.account}>
      <p>{accountLabel(name, provider)}</p>
      <form action={signOutToSignIn}>
        <button type="submit">Sign out</button>
      </form>
    </div>
  );
}
