"use client";

import { useEffect, useState } from "react";
import { compactDateTime, localDateTime } from "@/lib/dashboard/presentation";

/**
 * A timestamp in the reader's own zone. The server cannot know that zone, so
 * the ISO value is what the server and the first client render both show; the
 * effect then replaces it, which keeps hydration identical on both sides.
 */
export function LocalTime({
  value,
  id,
  compact = false,
}: {
  value: string;
  id?: string;
  compact?: boolean;
}) {
  const [label, setLabel] = useState(value);
  useEffect(() => {
    let active = true;
    // Set from a callback a microtask later, not synchronously in the effect
    // body (eslint-plugin-react-hooks 7 rejects the latter).
    Promise.resolve().then(() => {
      if (active)
        setLabel(compact ? compactDateTime(value) : localDateTime(value));
    });
    return () => {
      active = false;
    };
  }, [value, compact]);
  return (
    <time id={id} dateTime={value}>
      {label}
    </time>
  );
}
