"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./dashboard.module.css";
import type { RetentionSettings } from "@/lib/dashboard/types";
import { RETENTION_CHOICES, type RetentionSeconds } from "@/lib/retention";
import {
  loadRetention,
  saveRetention,
  settingsSignIn,
  singleFlight,
  uncertainRequest,
} from "./requests";

type Project = { id: string; name: string };

function label(seconds: RetentionSeconds) {
  return seconds === 0 ? "Off" : `${seconds / 86400} days`;
}

export function RetentionPanel({
  projects,
  initialSettings,
  storageLive,
}: {
  storageLive: boolean;
  projects: Project[];
  initialSettings?: RetentionSettings;
}) {
  const [settings, setSettings] = useState<RetentionSettings | null>(
    initialSettings ?? null,
  );
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [authentication, setAuthentication] = useState(false);
  const [selected, setSelected] = useState<{
    key: string;
    value: RetentionSeconds;
  } | null>(null);
  const [run] = useState(singleFlight);
  const lifetime = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    if (!initialSettings) {
      void (async () => {
        const result = await loadRetention(fetch, controller.signal);
        if (controller.signal.aborted) return;
        if (result.kind === "success") setSettings(result.value);
        else {
          setError(
            "Unable to load retention settings. Check current settings to try again.",
          );
          setUnknown(true);
          setAuthentication(result.kind === "authentication-required");
        }
      })();
    }
    return () => controller.abort();
  }, [initialSettings]);

  async function check(signal: AbortSignal, earlierChange: boolean) {
    setStatus("Checking current settings…");
    const result = await loadRetention(fetch, signal);
    if (signal.aborted) return;
    setSelected(null);
    if (result.kind === "success") {
      setSettings(result.value);
      setUnknown(false);
      setAuthentication(false);
      setError(null);
      setStatus(
        earlierChange
          ? "Current settings loaded. We could not confirm your earlier change."
          : "Current settings loaded.",
      );
    } else {
      setStatus("");
      setUnknown(true);
      setAuthentication(result.kind === "authentication-required");
      setError(uncertainRequest);
    }
  }

  async function checkCurrent() {
    await run("retention", async () => {
      const signal = lifetime.current!.signal;
      setSaving(true);
      setError(null);
      try {
        await check(signal, unknown);
      } finally {
        if (!signal.aborted) setSaving(false);
      }
    });
  }

  async function save(
    surface: "playground" | "api",
    seconds: RetentionSeconds,
    projectId?: string,
  ) {
    await run("retention", async () => {
      const signal = lifetime.current!.signal;
      setError(null);
      setAuthentication(false);
      setStatus("Saving retention setting…");
      setSaving(true);
      setSelected({ key: projectId ?? "playground", value: seconds });
      try {
        const result = await saveRetention(
          surface === "playground"
            ? { surface, retention_seconds: seconds }
            : {
                surface,
                project_id: projectId ?? "",
                retention_seconds: seconds,
              },
          fetch,
          signal,
        );
        if (signal.aborted) return;
        if (result.kind === "uncertain") {
          setUnknown(true);
          await check(signal, true);
          return;
        }
        setSelected(null);
        if (result.kind !== "success") {
          setStatus("");
          setAuthentication(result.kind === "authentication-required");
          setError(
            result.kind === "authentication-required"
              ? "Sign in to check your settings and try again."
              : "Retention change was rejected. Check your selection and permissions before trying again.",
          );
          return;
        }
        setStatus("Retention setting saved.");
        setSettings(
          (current) =>
            current && {
              playground_retention_seconds:
                surface === "playground"
                  ? result.value
                  : current.playground_retention_seconds,
              projects: current.projects.map((project) =>
                project.project_id === projectId
                  ? { ...project, retention_seconds: result.value }
                  : project,
              ),
            },
        );
      } finally {
        if (!signal.aborted) setSaving(false);
      }
    });
  }

  function options(
    key: string,
    value: RetentionSeconds,
    onChange: (seconds: RetentionSeconds) => void,
  ) {
    return (
      <select
        value={selected?.key === key ? selected.value : value}
        aria-disabled={saving}
        onChange={(event) => {
          if (!saving) onChange(Number(event.target.value) as RetentionSeconds);
        }}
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
      <h2 id="retention-heading">
        {storageLive ? "Retention" : "Retention preference"}
      </h2>
      {!storageLive ? (
        <>
          <p>
            Session storage is not available yet. Changing this preference does
            not start storing recordings.
          </p>
          <p>
            Choose how long to keep sessions when storage becomes available.
          </p>
        </>
      ) : null}
      <p>
        Lowering this applies to sessions already stored and raising it does
        not.
      </p>
      <p role="status" aria-live="polite">
        {settings ? status : error ? "" : "Loading retention settings…"}
      </p>
      {unknown && settings ? <p>Displayed settings are unconfirmed.</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <div className={styles.actions}>
        {authentication ? (
          <a href={settingsSignIn}>Sign in to continue</a>
        ) : null}
        {unknown || settings ? (
          <button
            type="button"
            aria-disabled={saving}
            onClick={() => {
              if (!saving) void checkCurrent();
            }}
          >
            Check current settings
          </button>
        ) : null}
      </div>
      {settings ? (
        <>
          <label>
            Playground recordings{" "}
            {options(
              "playground",
              settings.playground_retention_seconds,
              (seconds) => save("playground", seconds),
            )}
          </label>
          {projects.map((project) => {
            const value = projectSettings.get(project.id);
            return value === undefined ? null : (
              <label key={project.id}>
                {storageLive
                  ? `API project: ${project.name}`
                  : `API retention preference: ${project.name}`}{" "}
                {options(project.id, value, (seconds) =>
                  save("api", seconds, project.id),
                )}
              </label>
            );
          })}
        </>
      ) : null}
    </section>
  );
}
