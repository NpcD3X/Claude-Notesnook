// Configuration comes from the environment only. A missing or weak value stops
// the server with a message that names the variable and the rule, never the
// value.

export class ConfigError extends Error {
  constructor(variable, problem) {
    super(`${variable} ${problem}`);
    this.name = "ConfigError";
    this.variable = variable;
  }
}

const PLACEHOLDER_PASSWORDS = new Set([
  "password",
  "changeme",
  "change-me",
  "owner-password",
  "notesnook",
  "letmein",
]);

function required(env, name) {
  const value = env[name];
  if (typeof value !== "string" || value.trim() === "") {
    throw new ConfigError(name, "is required");
  }
  return value;
}

function password(env) {
  const value = required(env, "OWNER_PASSWORD");
  if (value.length < 12) {
    throw new ConfigError("OWNER_PASSWORD", "must be at least 12 characters");
  }
  if (PLACEHOLDER_PASSWORDS.has(value.toLowerCase())) {
    throw new ConfigError("OWNER_PASSWORD", "must not be a placeholder");
  }
  return value;
}

function signingSecret(env) {
  const value = required(env, "SIGNING_SECRET");
  if (value.length < 32) {
    throw new ConfigError("SIGNING_SECRET", "must be at least 32 characters");
  }
  if (/^(.)\1+$/.test(value)) {
    throw new ConfigError("SIGNING_SECRET", "must not be a single repeated character");
  }
  return value;
}

function publicUrl(env) {
  const value = required(env, "PUBLIC_URL");
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError("PUBLIC_URL", "must be an absolute URL");
  }
  const localhost = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(localhost && url.protocol === "http:")) {
    throw new ConfigError("PUBLIC_URL", "must use https (http is allowed only for localhost)");
  }
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new ConfigError("PUBLIC_URL", "must be an origin with no path, query or credentials");
  }
  if (/\.example\.(com|org|net)$/i.test(url.hostname)) {
    throw new ConfigError("PUBLIC_URL", "must be your real public URL, not the example");
  }
  return url.origin;
}

function integer(env, name, fallback, min, max) {
  const value = env[name];
  if (value === undefined || value === "") return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new ConfigError(name, `must be an integer between ${min} and ${max}`);
  }
  return number;
}

function tagMap(env) {
  const value = env.NOTESNOOK_TAGS;
  if (value === undefined || value.trim() === "") return {};
  const map = {};
  for (const pair of value.split(",")) {
    const item = pair.trim();
    if (!item) continue;
    const at = item.lastIndexOf(":");
    if (at <= 0) {
      throw new ConfigError("NOTESNOOK_TAGS", "must be a comma-separated list of name:24-hex-id");
    }
    const name = item.slice(0, at).trim().toLowerCase();
    const id = item.slice(at + 1).trim().toLowerCase();
    if (!/^[a-z0-9_-]{1,40}$/.test(name)) {
      throw new ConfigError("NOTESNOOK_TAGS", "tag names may use letters, numbers, dashes and underscores");
    }
    if (!/^[0-9a-f]{24}$/.test(id)) {
      throw new ConfigError("NOTESNOOK_TAGS", "each tag id must be 24 hexadecimal characters");
    }
    map[name] = id;
  }
  return map;
}

export function loadConfig(env = {}) {
  return Object.freeze({
    notesnookKey: required(env, "NOTESNOOK_INBOX_KEY"),
    ownerPassword: password(env),
    signingSecret: signingSecret(env),
    publicUrl: publicUrl(env),
    tagMap: Object.freeze(tagMap(env)),
    rateLimitPerMinute: integer(env, "RATE_LIMIT_PER_MINUTE", 6, 1, 30),
    accessTokenTtlSeconds: integer(env, "ACCESS_TOKEN_TTL_SECONDS", 3600, 300, 86_400),
    refreshTokenTtlSeconds: integer(env, "REFRESH_TOKEN_TTL_SECONDS", 30 * 86_400, 3600, 366 * 86_400),
    storageDir: env.STORAGE_DIR || "./data",
  });
}

export function describeConfigError(error) {
  return error instanceof ConfigError
    ? `configuration error: ${error.message}`
    : "configuration error: the server is not configured";
}
