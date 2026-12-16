// Tiny storage interface: get(key) -> string|null, put(key, value, {ttlSeconds}),
// delete(key). Everything is a string; callers serialise JSON themselves.
//
// The memory adapter is for tests and for hosts that do not mind losing OAuth
// state on restart. The file adapter is in src/adapters/file-storage.js and the
// Cloudflare KV adapter in src/adapters/kv-storage.js.

export function memoryStorage({ now = Date.now } = {}) {
  const items = new Map();
  return {
    async get(key) {
      const item = items.get(key);
      if (!item) return null;
      if (item.expiresAt !== null && item.expiresAt <= now()) {
        items.delete(key);
        return null;
      }
      return item.value;
    },
    async put(key, value, { ttlSeconds } = {}) {
      const expiresAt = Number.isFinite(ttlSeconds) ? now() + ttlSeconds * 1000 : null;
      items.set(key, { value: String(value), expiresAt });
    },
    async delete(key) {
      items.delete(key);
    },
  };
}

export function isStorage(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof value.get === "function" &&
    typeof value.put === "function" &&
    typeof value.delete === "function"
  );
}
