import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const APP_DIR = fileURLToPath(
  new URL("../../src/app/", import.meta.url),
);

// Every page.tsx under src/app, as a route path such as "/" or "/dashboard/usage".
export function appRoutes(): string[] {
  return readdirSync(APP_DIR, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file === "page.tsx" || file.endsWith("/page.tsx"))
    .map((file) => "/" + file.replace(/\/?page\.tsx$/, ""))
    .sort();
}
