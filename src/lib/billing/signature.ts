import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyStripeSignature(args: {
  payload: string;
  header: string;
  secret: string;
  nowSeconds: number;
  toleranceSeconds?: number;
}): boolean {
  try {
    const fields: Array<[string, string]> = args.header
      .split(",")
      .map((field) => {
        const separator = field.indexOf("=");
        return separator === -1
          ? [field.trim(), ""]
          : [field.slice(0, separator).trim(), field.slice(separator + 1)];
      });
    const timestampValue = fields.find(([name]) => name === "t")?.[1];
    const signatures = fields
      .filter(([name]) => name === "v1")
      .map(([, value]) => value);

    if (!timestampValue || signatures.length === 0) return false;
    if (!/^\d+$/.test(timestampValue)) return false;
    const timestamp = Number(timestampValue);
    if (!Number.isSafeInteger(timestamp)) return false;
    const toleranceSeconds = args.toleranceSeconds ?? 300;
    if (
      !Number.isFinite(args.nowSeconds) ||
      !Number.isFinite(toleranceSeconds) ||
      Math.abs(args.nowSeconds - timestamp) > toleranceSeconds
    ) {
      return false;
    }

    const expected = createHmac("sha256", args.secret)
      .update(`${timestampValue}.${args.payload}`)
      .digest();
    let valid = false;
    let malformed = false;
    for (const signature of signatures) {
      if (!/^[0-9a-fA-F]{64}$/.test(signature)) {
        malformed = true;
        continue;
      }
      const candidate = Buffer.from(signature, "hex");
      // timingSafeEqual is only safe to call with equal-length buffers.
      const matches = timingSafeEqual(expected, candidate);
      valid = valid || matches;
    }
    // Fail closed on a malformed candidate even when another one matched.
    // Stripe only ever sends well-formed hex, so this costs nothing in
    // practice; a header carrying junk alongside a good signature is not
    // something we want to accept.
    return valid && !malformed;
  } catch {
    return false;
  }
}
