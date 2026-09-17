import Link from "next/link";
import styles from "./dashboard.module.css";

type Choice = { id: string; name: string; href: string };

// One labelled list per scope. The current choice is marked for assistive
// technology with aria-current and for sight with a filled chip and a tick,
// so colour is not the only signal.
export function ScopeSwitcher({
  label,
  choices,
  currentId,
}: {
  label: string;
  choices: Choice[];
  currentId: string;
}) {
  const id = `scope-${label.toLowerCase()}`;
  return (
    <div className={styles.scope}>
      <span id={id} className={styles.scopeLabel}>
        {label}
      </span>
      <ul aria-labelledby={id} className={styles.chips}>
        {choices.map((choice) => {
          const current = choice.id === currentId;
          return (
            <li key={choice.id}>
              <Link
                href={choice.href}
                aria-current={current ? "true" : undefined}
                className={current ? styles.chipCurrent : styles.chip}
              >
                {current ? <span aria-hidden="true">✓ </span> : null}
                {choice.name}
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
