export const SITE_TITLE = "SpeechRelay Control";

// The page name comes first so it survives truncation in a narrow tab (#128).
export function pageTitle(page: string): string {
  return `${page} · ${SITE_TITLE}`;
}
