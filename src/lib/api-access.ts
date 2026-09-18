const API_ACCESS_PLAN_CODES = "API_ACCESS_PLAN_CODES";

export const API_WAITLIST_URL = "https://www.speechrelay.online/waitlist";

/**
 * API access stays closed until an owner-authorized launch names the plans that
 * may issue keys. An empty setting is the safe default on every deployment.
 */
export function apiAccessForPlan(planCode: string) {
  const enabledPlans = (process.env[API_ACCESS_PLAN_CODES] ?? "")
    .split(",")
    .map((code) => code.trim())
    .filter(Boolean);
  return enabledPlans.includes(planCode);
}
