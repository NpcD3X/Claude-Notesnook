// Fixed-window rate limiter. One counter per window, stored with a TTL. The
// default is 6 save_note calls per minute, well under Notesnook's 60/minute.

export async function checkRateLimit(
  storage,
  { name, limit, windowSeconds, now = Date.now() },
) {
  const bucket = Math.floor(now / (windowSeconds * 1000));
  const key = `rate:${name}:${bucket}`;
  const raw = await storage.get(key);
  const count = Number.parseInt(raw ?? "0", 10) || 0;
  if (count >= limit) {
    const resetAt = (bucket + 1) * windowSeconds * 1000;
    return { allowed: false, retryAfter: Math.max(1, Math.ceil((resetAt - now) / 1000)) };
  }
  await storage.put(key, String(count + 1), { ttlSeconds: windowSeconds * 2 });
  return { allowed: true, retryAfter: 0 };
}
