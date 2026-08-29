export type BillingConfig = {
  secretKey: string;
  webhookSecret: string;
  priceId: string;
  successUrl: string;
  cancelUrl: string;
};

export function getBillingConfig(
  env: NodeJS.ProcessEnv = process.env,
): BillingConfig | null {
  const secretKey = env.STRIPE_SECRET_KEY;
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET;
  const priceId = env.STRIPE_PRICE_ID;
  const successUrl = env.STRIPE_SUCCESS_URL;
  const cancelUrl = env.STRIPE_CANCEL_URL;

  if (!secretKey || !webhookSecret || !priceId || !successUrl || !cancelUrl) {
    return null;
  }

  return { secretKey, webhookSecret, priceId, successUrl, cancelUrl };
}
