import type { BillingConfig } from "./config";

export class StripeApiError extends Error {
  constructor(public readonly status: number) {
    super(`Stripe API request failed with status ${status}`);
    this.name = "StripeApiError";
  }
}

export async function createCheckoutSession(args: {
  config: BillingConfig;
  customerEmail: string;
  clientReferenceId: string;
  metadata?: Record<string, string>;
  fetchImpl?: typeof fetch;
}): Promise<{ id: string; url: string }> {
  const body = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": args.config.priceId,
    "line_items[0][quantity]": "1",
    customer_email: args.customerEmail,
    client_reference_id: args.clientReferenceId,
    success_url: args.config.successUrl,
    cancel_url: args.config.cancelUrl,
  });
  for (const [key, value] of Object.entries(args.metadata ?? {})) {
    body.set(`metadata[${key}]`, value);
  }
  const response = await (args.fetchImpl ?? fetch)(
    "https://api.stripe.com/v1/checkout/sessions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${args.config.secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    },
  );
  if (!response.ok) throw new StripeApiError(response.status);
  const data: unknown = await response.json();
  if (
    !data ||
    typeof data !== "object" ||
    typeof (data as { id?: unknown }).id !== "string" ||
    typeof (data as { url?: unknown }).url !== "string"
  ) {
    throw new Error("Stripe API returned an invalid checkout session");
  }
  return data as { id: string; url: string };
}
