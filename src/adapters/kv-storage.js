// Cloudflare KV storage. KV requires expirationTtl to be at least 60 seconds,
// so short-lived values are kept for 60 seconds even when the caller asks for
// less. That only makes an expired OAuth code live slightly longer in storage;
// the code record also carries its own expiry and is checked by the caller.

export function kvStorage(kv) {
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function" || typeof kv.delete !== "function") {
    throw new Error("the OAUTH_KV binding is missing");
  }
  return {
    get: (key) => kv.get(key, "text"),
    put: (key, value, { ttlSeconds } = {}) =>
      Number.isFinite(ttlSeconds)
        ? kv.put(key, String(value), { expirationTtl: Math.max(60, Math.ceil(ttlSeconds)) })
        : kv.put(key, String(value)),
    delete: (key) => kv.delete(key),
  };
}
