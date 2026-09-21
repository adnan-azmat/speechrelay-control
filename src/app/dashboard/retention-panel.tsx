"use client";

import { useEffect, useState } from "react";
import type { RetentionSettings } from "@/lib/dashboard/types";
import { RETENTION_CHOICES, type RetentionSeconds } from "@/lib/retention";
import { saveRetention } from "./requests";

type Project = { id: string; name: string };

function label(seconds: RetentionSeconds) {
  return seconds === 0 ? "Off" : `${seconds / 86400} days`;
}

export function RetentionPanel({
  projects,
  initialSettings,
}: {
  projects: Project[];
  initialSettings?: RetentionSettings;
}) {
  const [settings, setSettings] = useState<RetentionSettings | null>(
    initialSettings ?? null,
  );
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  // One save at a time: a second change while one is in flight could land out
  // of order and leave the screen showing a value that was not persisted.
  const [saving, setSaving] = useState(false);

  // State is set from the request's callback rather than in the effect body,
  // and the flag drops a response that lands after unmount.
  useEffect(() => {
    if (initialSettings) return;
    let cancelled = false;
    fetch("/api/settings/retention")
      .then(async (response) => ({
        ok: response.ok,
        body: (await response.json()) as unknown,
      }))
      .then(({ ok, body }) => {
        if (cancelled) return;
        if (!ok) {
          setError("Unable to load retention settings");
          return;
        }
        setSettings(body as RetentionSettings);
      })
      .catch(() => {
        if (!cancelled) setError("Unable to load retention settings");
      });
    return () => {
      cancelled = true;
    };
  }, [initialSettings]);

  async function save(
    surface: "playground" | "api",
    seconds: RetentionSeconds,
    projectId?: string,
  ) {
    setError(null);
    setStatus("Saving retention setting…");
    setSaving(true);
    const persisted = await saveRetention(
      surface === "playground"
        ? { surface, retention_seconds: seconds }
        : { surface, project_id: projectId ?? "", retention_seconds: seconds },
    );
    setSaving(false);
    if (persisted === null) {
      // The select stays on the stored value, which is still in effect.
      setStatus("");
      setError(
        "Unable to save retention setting. The previous value is unchanged.",
      );
      return;
    }
    setStatus("Retention setting saved.");
    setSettings(
      (current) =>
        current && {
          playground_retention_seconds:
            surface === "playground"
              ? persisted
              : current.playground_retention_seconds,
          projects: current.projects.map((project) =>
            project.project_id === projectId
              ? { ...project, retention_seconds: persisted }
              : project,
          ),
        },
    );
  }

  function options(
    value: RetentionSeconds,
    onChange: (seconds: RetentionSeconds) => void,
  ) {
    return (
      <select
        value={value}
        disabled={saving}
        onChange={(event) =>
          onChange(Number(event.target.value) as RetentionSeconds)
        }
      >
        {RETENTION_CHOICES.map((seconds) => (
          <option key={seconds} value={seconds}>
            {label(seconds)}
          </option>
        ))}
      </select>
    );
  }

  const projectSettings = new Map(
    settings?.projects.map((project) => [
      project.project_id,
      project.retention_seconds,
    ]),
  );
  return (
    <section aria-labelledby="retention-heading">
      <h2 id="retention-heading">Retention</h2>
      <p>
        Lowering this applies to sessions already stored and raising it does
        not.
      </p>
      <p role="status" aria-live="polite">
        {settings ? status : error ? "" : "Loading retention settings…"}
      </p>
      {error ? <p role="alert">{error}</p> : null}
      {settings ? (
        <>
          <label>
            Playground{" "}
            {options(settings.playground_retention_seconds, (seconds) =>
              save("playground", seconds),
            )}
          </label>
          {projects.map((project) => {
            const value = projectSettings.get(project.id);
            return value === undefined ? null : (
              <label key={project.id}>
                {project.name}{" "}
                {options(value, (seconds) => save("api", seconds, project.id))}
              </label>
            );
          })}
        </>
      ) : null}
    </section>
  );
}
