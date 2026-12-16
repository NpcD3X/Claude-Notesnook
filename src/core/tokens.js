// Signed tokens and constant-time comparisons, using Web Crypto only.
//
// Access tokens are stateless: v1.<base64url(payload)>.<base64url(HMAC-SHA256)>
// The server can verify them on any host without a database. Refresh tokens and
// OAuth codes are random opaque strings stored by the storage adapter (PR D).

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const TOKEN_PREFIX = "cn1";

export function base64UrlEncode(bytes) {
  const array = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (const byte of array) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(text) {
  const padded = String(text).replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function randomToken(bytes = 32) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return base64UrlEncode(buffer);
}

async function hmacKey(secret) {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

export async function sha256Base64Url(text) {
  return base64UrlEncode(await crypto.subtle.digest("SHA-256", encoder.encode(String(text))));
}

export async function signText(secret, text) {
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(String(text)));
  return base64UrlEncode(signature);
}

export async function verifyText(secret, text, signature) {
  try {
    return await crypto.subtle.verify(
      "HMAC",
      await hmacKey(secret),
      base64UrlDecode(signature),
      encoder.encode(String(text)),
    );
  } catch {
    return false;
  }
}

export function constantTimeEqual(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index];
  return difference === 0;
}

export async function verifySecret(candidate, expected) {
  if (typeof candidate !== "string" || typeof expected !== "string") return false;
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(candidate)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return constantTimeEqual(new Uint8Array(left), new Uint8Array(right));
}

export function tokenAudience(config) {
  return `${config.publicUrl}/mcp`;
}

export async function signAccessToken(config, { now = Date.now(), ttlSeconds = config.accessTokenTtlSeconds } = {}) {
  const issuedAt = Math.floor(now / 1000);
  const payload = {
    sub: "owner",
    aud: tokenAudience(config),
    iat: issuedAt,
    exp: issuedAt + ttlSeconds,
    jti: randomToken(16),
    scope: "notes:write",
  };
  const body = `${TOKEN_PREFIX}.${base64UrlEncode(encoder.encode(JSON.stringify(payload)))}`;
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(config.signingSecret), encoder.encode(body));
  return `${body}.${base64UrlEncode(signature)}`;
}

export async function verifyAccessToken(config, token, { now = Date.now() } = {}) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) return null;

  const body = `${parts[0]}.${parts[1]}`;
  let signature;
  try {
    signature = base64UrlDecode(parts[2]);
  } catch {
    return null;
  }
  const valid = await crypto.subtle.verify(
    "HMAC",
    await hmacKey(config.signingSecret),
    signature,
    encoder.encode(body),
  );
  if (!valid) return null;

  let payload;
  try {
    payload = JSON.parse(decoder.decode(base64UrlDecode(parts[1])));
  } catch {
    return null;
  }

  const nowSeconds = Math.floor(now / 1000);
  if (!payload || typeof payload !== "object") return null;
  if (payload.sub !== "owner" || payload.aud !== tokenAudience(config) || payload.scope !== "notes:write") return null;
  if (!Number.isInteger(payload.exp) || payload.exp <= nowSeconds) return null;
  if (!Number.isInteger(payload.iat) || payload.iat > nowSeconds + 60) return null;
  return payload;
}
