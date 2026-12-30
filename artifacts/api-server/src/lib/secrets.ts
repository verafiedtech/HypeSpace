import crypto from "node:crypto";
import { logger } from "./logger";

/**
 * Encryption for credentials we store on behalf of a customer: SMTP passwords,
 * CRM API keys, AI provider keys.
 *
 * Reads survive both formats, so existing plaintext rows keep working and are
 * re-encrypted the next time they are written. Writes always encrypt.
 */

const PREFIX = "enc:v1:";

function loadKey(): Buffer {
  const raw = process.env.ENCRYPTION_KEY;
  if (raw) {
    const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
    if (key.length !== 32) {
      throw new Error("ENCRYPTION_KEY must be 32 bytes (64 hex chars, or base64). Generate one with: openssl rand -hex 32");
    }
    return key;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("ENCRYPTION_KEY env var is required in production (stored SMTP/CRM/AI credentials)");
  }
  logger.warn("ENCRYPTION_KEY unset — using a fixed development key. Never use this in production.");
  return crypto.createHash("sha256").update("hypespace-dev-key").digest();
}

let cachedKey: Buffer | null = null;
function key(): Buffer {
  if (!cachedKey) cachedKey = loadKey();
  return cachedKey;
}

/** Validates configuration at boot so a missing key fails fast, not on first save. */
export function assertEncryptionConfigured(): void {
  key();
}

export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return PREFIX + [iv, cipher.getAuthTag(), ciphertext].map((b) => b.toString("base64")).join(":");
}

export function isEncrypted(value: string): boolean {
  return value.startsWith(PREFIX);
}

/** Returns plaintext unchanged, so rows written before encryption still read. */
export function decryptSecret(value: string): string {
  if (!isEncrypted(value)) return value;
  const [ivB64, tagB64, ctB64] = value.slice(PREFIX.length).split(":");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64")), decipher.final()]).toString("utf8");
}

/**
 * Metadata keys holding credentials. Matched case-insensitively against the
 * whole key, plus any key ending in one of these (e.g. "clientSecret").
 */
const SECRET_KEYS = ["pass", "password", "apikey", "api_key", "token", "secret", "privatekey", "accesstoken", "refreshtoken"];

export function isSecretKey(name: string): boolean {
  const k = name.toLowerCase();
  return SECRET_KEYS.some((s) => k === s || k.endsWith(s));
}

/** Shown instead of a stored credential. Writes that echo it back are ignored. */
export const REDACTED = "__stored__";

type Meta = Record<string, unknown>;

/**
 * The metadata column is typed as unknown. Returns undefined for "not supplied"
 * (so an update leaves the column alone) and null for an explicit clear.
 */
function asMeta(value: unknown): Meta | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Meta;
}

/** Encrypts every credential in a metadata object before it is stored. */
export function encryptMetadata(metadata: unknown): Meta | null | undefined {
  const meta = asMeta(metadata);
  if (!meta) return meta;
  const out: Meta = {};
  for (const [k, v] of Object.entries(meta)) {
    out[k] = isSecretKey(k) && typeof v === "string" && v !== "" && !isEncrypted(v) ? encryptSecret(v) : v;
  }
  return out;
}

/** Decrypts credentials for server-side use. Never send the result to a client. */
export function decryptMetadata(metadata: unknown): Meta {
  const meta = asMeta(metadata);
  if (!meta) return {};
  const out: Meta = {};
  for (const [k, v] of Object.entries(meta)) {
    out[k] = isSecretKey(k) && typeof v === "string" ? decryptSecret(v) : v;
  }
  return out;
}

/**
 * Replaces credentials with REDACTED and adds a `<key>Set` flag, so the UI can
 * show "already saved" without the value ever leaving the server.
 */
export function redactMetadata(metadata: unknown): Meta | null | undefined {
  const meta = asMeta(metadata);
  if (!meta) return meta;
  const out: Meta = {};
  for (const [k, v] of Object.entries(meta)) {
    if (isSecretKey(k) && typeof v === "string") {
      out[k] = v === "" ? "" : REDACTED;
      out[`${k}Set`] = v !== "";
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Merges an incoming metadata object over what is stored, keeping any
 * credential the client left blank or echoed back as REDACTED. Also drops the
 * `<key>Set` flags that redactMetadata added, so they are not stored.
 */
export function mergeMetadataSecrets(incoming: unknown, stored: unknown): Meta | null | undefined {
  const next = asMeta(incoming);
  if (!next) return next;
  const prev = asMeta(stored) ?? {};
  const out: Meta = {};
  for (const [k, v] of Object.entries(next)) {
    if (k.endsWith("Set") && isSecretKey(k.slice(0, -3))) continue;
    if (isSecretKey(k) && (v === REDACTED || v === "" || v == null) && prev[k] != null) {
      out[k] = prev[k];
    } else {
      out[k] = v;
    }
  }
  // Keep credentials the client did not mention at all.
  for (const [k, v] of Object.entries(prev)) {
    if (!(k in out) && isSecretKey(k)) out[k] = v;
  }
  return out;
}
