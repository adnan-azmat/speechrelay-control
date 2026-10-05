"use client";

import { useEffect } from "react";

// Cookieless page-view counts from Vercel Web Analytics (owner, 2026-10-04,
// #313), loaded from this site's own origin so the strict CSP's `script-src
// 'self'` and `connect-src 'self'` cover the script and its beacon. This is
// deliberately not `@vercel/analytics`: in development that package loads
// its script from a Vercel CDN origin, and its route field reaches the beacon
// without passing through `beforeSend`, so the redaction below could not
// cover it. The script's own history tracking records soft navigations.
export const ANALYTICS_SCRIPT = "/_vercel/insights/script.js";

type AnalyticsEvent = { type: "pageview" | "event"; url: string };

declare global {
  interface Window {
    va?: (...params: unknown[]) => void;
    vaq?: unknown[][];
  }
}

// The URL as it is recorded: no query string, no fragment, and each path that
// starts with an identifier route ("/dashboard/sessions/[sessionId]") keeps
// the bracketed name in place of the identifier. The published privacy policy
// promises this shortening, so a page route that carries an identifier must
// be listed by the site that renders it.
export function recordedUrl(
  url: string,
  identifierRoutes: readonly string[],
): string {
  const recorded = new URL(url);
  recorded.search = "";
  recorded.hash = "";
  const segments = recorded.pathname.split("/");
  for (const route of identifierRoutes) {
    const pattern = route.split("/");
    if (pattern.length > segments.length) continue;
    const matches = pattern.every((part, index) =>
      part.startsWith("[") ? segments[index] !== "" : part === segments[index],
    );
    if (!matches) continue;
    pattern.forEach((part, index) => {
      if (part.startsWith("[")) segments[index] = part;
    });
  }
  recorded.pathname = segments.join("/");
  return recorded.href;
}

// Page views only (#313): any other event is dropped before it is sent.
export function recordedEvent(
  event: AnalyticsEvent,
  identifierRoutes: readonly string[],
): AnalyticsEvent | null {
  if (event.type !== "pageview") return null;
  return { ...event, url: recordedUrl(event.url, identifierRoutes) };
}

export function SiteAnalytics({
  identifierRoutes = [],
}: {
  identifierRoutes?: readonly string[];
}) {
  useEffect(() => {
    // Only deployed builds have the script; `next dev` would answer 404.
    if (process.env.NODE_ENV !== "production") return;
    if (window.va) return;
    // The script reads its queue when it loads, so `beforeSend` is in place
    // before the first page view is sent.
    window.va = (...params: unknown[]) => {
      (window.vaq ??= []).push(params);
    };
    window.va("beforeSend", (event: AnalyticsEvent) =>
      recordedEvent(event, identifierRoutes),
    );
    const script = document.createElement("script");
    script.src = ANALYTICS_SCRIPT;
    script.defer = true;
    document.head.appendChild(script);
    // Once per page load: the routes are a constant of the site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
