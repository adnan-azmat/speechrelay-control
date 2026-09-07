"use client";

import { useEffect, useState } from "react";
import { RETENTION_CHOICES, type RetentionSeconds } from "@/lib/retention";

type Project = { id: string; name: string };
type Settings = {
  playground_retention_seconds: RetentionSeconds;
  projects: Array<{ project_id: string; retention_seconds: RetentionSeconds }>;
};

function label(seconds: RetentionSeconds) {
  return seconds === 0 ? "Off" : `${seconds / 86400} days`;
}

export function RetentionPanel({ projects }: { projects: Project[] }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);

  // State is set from the request's callback rather than in the effect body,
  // and the flag drops a response that lands after unmount.
  useEffect(() => {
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
        setSettings(body as Settings);
      })
      .catch(() => {
        if (!cancelled) setError("Unable to load retention settings");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function save(
    surface: "playground" | "api",
    seconds: RetentionSeconds,
    projectId?: string,
  ) {
    setError(null);
    const response = await fetch("/api/settings/retention", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        surface,
        project_id: projectId,
        retention_seconds: seconds,
      }),
    });
    if (!response.ok || !settings) {
      setError("Unable to save retention setting");
      return;
    }
    setSettings({
      playground_retention_seconds:
        surface === "playground"
          ? seconds
          : settings.playground_retention_seconds,
      projects: settings.projects.map((project) =>
        project.project_id === projectId
          ? { ...project, retention_seconds: seconds }
          : project,
      ),
    });
  }

  function options(
    value: RetentionSeconds,
    onChange: (seconds: RetentionSeconds) => void,
  ) {
    return (
      <select
        value={value}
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
