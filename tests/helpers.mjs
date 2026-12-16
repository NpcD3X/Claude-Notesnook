import { loadConfig } from "../src/core/config.js";
import { signAccessToken } from "../src/core/tokens.js";

export const testEnv = (overrides = {}) => ({
  NOTESNOOK_INBOX_KEY: "test-inbox-key-not-real",
  OWNER_PASSWORD: "correct-horse-battery-staple",
  SIGNING_SECRET: "test-signing-secret-0123456789abcdef",
  PUBLIC_URL: "https://notes.test",
  ...overrides,
});

export const testConfig = (overrides = {}) => loadConfig(testEnv(overrides));

export async function accessToken(overrides = {}, options = {}) {
  return signAccessToken(testConfig(overrides), options);
}

/**
 * Builds a Request for the MCP endpoint. token: true mints one, a string is
 * used as the bearer value, false sends no Authorization header.
 */
export async function mcpRequest(
  body,
  { env = testEnv(), headers = {}, token = true, url = "https://notes.test/mcp", method = "POST" } = {},
) {
  const requestHeaders = { "content-type": "application/json", ...headers };
  if (token === true) requestHeaders.authorization = `Bearer ${await accessToken(env)}`;
  else if (typeof token === "string") {
    requestHeaders.authorization = token.startsWith("Bearer ") ? token : `Bearer ${token}`;
  }

  const init = { method, headers: requestHeaders };
  if (method !== "GET" && method !== "HEAD" && body !== undefined) {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return new Request(url, init);
}

export const rpc = (id, method, params) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params === undefined ? {} : { params }),
});

export async function withFetch(handler, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}
