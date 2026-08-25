import { createHash, randomBytes } from "node:crypto";
export const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
export function randomAlphabet(length: number): string {
  return Array.from(randomBytes(length), (byte) => alphabet[byte & 31]).join(
    "",
  );
}
export function generateToken() {
  const keyId = randomAlphabet(16);
  const secret = randomAlphabet(32);
  return { keyId, secret, token: `srk_${keyId}_${secret}` };
}
export function digest(salt: string, secret: string): string {
  return createHash("sha256")
    .update(
      Buffer.concat([Buffer.from(salt, "hex"), Buffer.from(secret, "utf8")]),
    )
    .digest("hex");
}
