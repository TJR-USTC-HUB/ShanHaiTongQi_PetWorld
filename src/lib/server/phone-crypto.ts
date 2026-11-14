import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

function keyFromEnv(name: "PHONE_ENC_KEY" | "PHONE_HMAC_KEY") {
  const raw = process.env[name];
  if (!raw) throw new Error(`${name} is missing`);
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32 || key.toString("base64") !== raw) throw new Error(`${name} must be canonical Base64 for 32 bytes`);
  return key;
}

function encryptWithKey(value: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFromEnv("PHONE_ENC_KEY"), nonce);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), nonce, ciphertext, cipher.getAuthTag()]);
}

function decryptWithKey(payload: Uint8Array) {
  const bytes = Buffer.from(payload);
  if (bytes.length < 1 + 12 + 16 || bytes[0] !== 1) throw new Error("SECRET_CIPHERTEXT_INVALID");
  const decipher = createDecipheriv("aes-256-gcm", keyFromEnv("PHONE_ENC_KEY"), bytes.subarray(1, 13));
  decipher.setAuthTag(bytes.subarray(bytes.length - 16));
  return Buffer.concat([decipher.update(bytes.subarray(13, bytes.length - 16)), decipher.final()]).toString("utf8");
}

export function normalizePhone(countryCode: string, nationalNumber: string) {
  const country = countryCode.replace(/\D/g, "");
  const number = nationalNumber.replace(/\D/g, "");
  if (!country || !number || number.length < 6 || number.length > 20) throw new Error("PHONE_INVALID");
  return `${country}:${number}`;
}

export function phoneLookupHmac(normalizedPhone: string) {
  return createHmac("sha256", keyFromEnv("PHONE_HMAC_KEY")).update(normalizedPhone).digest();
}

/** AES-256-GCM envelope: version byte, 12-byte nonce, ciphertext, 16-byte tag. */
export function encryptPhone(normalizedPhone: string) {
  return encryptWithKey(normalizedPhone);
}

export function decryptPhone(payload: Uint8Array) {
  return decryptWithKey(payload);
}

export const encryptIntegrationSecret = encryptWithKey;
export const decryptIntegrationSecret = decryptWithKey;

export function redactPhone(normalizedPhone: string) {
  const [, number] = normalizedPhone.split(":");
  return `***${number?.slice(-4) ?? ""}`;
}
