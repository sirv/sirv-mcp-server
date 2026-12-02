import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Sirv has no user-facing OAuth yet, so the hosted MCP server acts as its own
 * OAuth 2.1 authorization server and stores the user's Sirv API credentials on
 * their behalf. Those credentials are never held in plaintext at rest: they are
 * sealed with AES-256-GCM under a key derived from SIRV_MCP_TOKEN_SECRET.
 *
 * When Sirv ships a real authorization server, AUTH_MODE=proxy takes over and
 * this module is no longer on the path (see src/oauth/index.ts).
 */

const VERSION = "v1";
const KEY_BYTES = 32;
const IV_BYTES = 12;

export interface SirvCredentials {
  clientId: string;
  clientSecret: string;
  accountAlias?: string;
  /** Secret of the account's JWT-protected folder, if the user supplied one. */
  jwtSecret?: string;
}

export interface Sealer {
  seal(value: SirvCredentials): string;
  unseal(sealed: string): SirvCredentials;
}

export class SealError extends Error {}

/**
 * Derive an encryption key from the deployment secret and return seal/unseal.
 * The secret must be stable across restarts and shared by every instance,
 * otherwise previously issued tokens stop decrypting.
 */
export function createSealer(secret: string): Sealer {
  if (secret.length < 32) {
    throw new SealError(
      "SIRV_MCP_TOKEN_SECRET must be at least 32 characters. Generate one with: openssl rand -hex 32",
    );
  }

  const key = Buffer.from(
    hkdfSync("sha256", Buffer.from(secret, "utf8"), Buffer.alloc(0), "sirv-mcp-oauth", KEY_BYTES),
  );

  return {
    seal(value) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const plaintext = Buffer.from(JSON.stringify(value), "utf8");
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [VERSION, b64(iv), b64(tag), b64(ciphertext)].join(".");
    },

    unseal(sealed) {
      const [version, iv, tag, ciphertext] = sealed.split(".");
      if (version !== VERSION || !iv || !tag || !ciphertext) {
        throw new SealError("Malformed sealed credential blob.");
      }
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, unb64(iv));
        decipher.setAuthTag(unb64(tag));
        const plaintext = Buffer.concat([decipher.update(unb64(ciphertext)), decipher.final()]);
        return JSON.parse(plaintext.toString("utf8")) as SirvCredentials;
      } catch {
        // Wrong key, tampered blob, or a secret that was rotated.
        throw new SealError("Could not decrypt stored credentials.");
      }
    },
  };
}

/** Opaque, URL-safe random identifier for codes and tokens. */
export function randomId(bytes = 32): string {
  return b64(randomBytes(bytes));
}

function b64(buf: Buffer): string {
  return buf.toString("base64url");
}

function unb64(value: string): Buffer {
  return Buffer.from(value, "base64url");
}
