import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import { assertZoomEncryptionKey } from "./config";

const AES_ALGORITHM = "aes-256-gcm";
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;

/**
 * Encrypts plaintext using AES-256-GCM with a random 12-byte IV per call.
 * Output format: `<ivBase64>.<authTagBase64>.<ciphertextBase64>`
 */
export function encryptZoomToken(plaintext: string, keyHex?: string): string {
  const key = assertZoomEncryptionKey(keyHex);
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv(AES_ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return [
    iv.toString("base64"),
    authTag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(".");
}

/**
 * Decrypts a token encrypted by `encryptZoomToken`.
 * Throws on malformed payload, wrong key, or tampered IV / auth tag / ciphertext.
 */
export function decryptZoomToken(payload: string, keyHex?: string): string {
  const key = assertZoomEncryptionKey(keyHex);
  const parts = payload.split(".");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted token payload format");
  }

  const [ivB64, authTagB64, ciphertextB64] = parts;
  if (!ivB64 || !authTagB64 || ciphertextB64 === undefined) {
    throw new Error("Invalid encrypted token payload segments");
  }

  const iv = Buffer.from(ivB64, "base64");
  const authTag = Buffer.from(authTagB64, "base64");
  const ciphertext = Buffer.from(ciphertextB64, "base64");

  if (iv.length !== IV_LENGTH_BYTES) {
    throw new Error("Invalid encrypted token IV length");
  }
  if (authTag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new Error("Invalid encrypted token auth tag length");
  }

  const decipher = createDecipheriv(AES_ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  decipher.setAuthTag(authTag);

  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString("utf8");
}

/** Generates a random 32-byte OAuth state value and its SHA-256 hash. */
export function generateOAuthState(): { rawState: string; stateHash: string } {
  const rawState = randomBytes(32).toString("hex");
  return {
    rawState,
    stateHash: hashOAuthState(rawState),
  };
}

export function hashOAuthState(rawState: string): string {
  return createHash("sha256").update(rawState, "utf8").digest("hex");
}

/** Computes Zoom webhook endpoint validation CRC encryptedToken. */
export function computeZoomValidationToken(
  plainToken: string,
  webhookSecretToken: string,
): string {
  return createHmac("sha256", webhookSecretToken)
    .update(plainToken, "utf8")
    .digest("hex");
}

export interface VerifyWebhookParams {
  rawBody: string;
  timestampHeader: string | null | undefined;
  signatureHeader: string | null | undefined;
  webhookSecretToken: string;
  nowMs?: number;
  maxAgeSeconds?: number;
}

export interface VerifyWebhookResult {
  valid: boolean;
  reason?: string;
}

/**
 * Verifies Zoom webhook HMAC-SHA256 signature and timestamp freshness.
 * Must be called with the raw unparsed request body string.
 */
export function verifyZoomWebhookSignature({
  rawBody,
  timestampHeader,
  signatureHeader,
  webhookSecretToken,
  nowMs = Date.now(),
  maxAgeSeconds = 300,
}: VerifyWebhookParams): VerifyWebhookResult {
  if (!webhookSecretToken) {
    return { valid: false, reason: "Webhook secret token is not configured" };
  }
  if (!timestampHeader || !signatureHeader) {
    return { valid: false, reason: "Missing Zoom signature headers" };
  }
  if (!/^\d+$/.test(timestampHeader)) {
    return { valid: false, reason: "Invalid Zoom request timestamp" };
  }

  const timestampSec = Number(timestampHeader);
  const nowSec = Math.floor(nowMs / 1000);
  if (Math.abs(nowSec - timestampSec) > maxAgeSeconds) {
    return { valid: false, reason: "Webhook timestamp outside allowed window" };
  }

  const message = `v0:${timestampHeader}:${rawBody}`;
  const expected = `v0=${createHmac("sha256", webhookSecretToken)
    .update(message, "utf8")
    .digest("hex")}`;

  const providedBuf = Buffer.from(signatureHeader, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return { valid: false, reason: "Webhook signature mismatch" };
  }

  if (!timingSafeEqual(providedBuf, expectedBuf)) {
    return { valid: false, reason: "Webhook signature mismatch" };
  }

  return { valid: true };
}
