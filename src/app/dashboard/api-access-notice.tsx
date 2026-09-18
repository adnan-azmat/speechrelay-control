import { API_WAITLIST_URL } from "@/lib/api-access";

export function ApiAccessNotice() {
  return (
    <div aria-labelledby="api-access-closed">
      <h3 id="api-access-closed">API access isn&apos;t open yet</h3>
      <p>
        Key issuance is not available yet. Join the waitlist to hear when API
        access opens.
      </p>
      <a href={API_WAITLIST_URL}>Join the API waitlist</a>
    </div>
  );
}
